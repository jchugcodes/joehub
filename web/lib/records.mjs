import { randomUUID } from "node:crypto";
import { requireTasks } from "./api.mjs";
import { isCalendarDate } from "./tasks.mjs";
import { findPrincipal, bearerToken, hitRate, openBotClient } from "./bot-auth.mjs";
import { INGEST_RATE_LIMIT, INGEST_RATE_WINDOW_MS, RECORDS_ROLE } from "./ingest.mjs";

// NR: tables moved off Notion for the bots. Bots with a "records" token, and Joe's session, read and write them here.
// Each column is free text ("text", or "long" for notes-like fields), a YYYY-MM-DD "date", or whole "cents" (>= 0).
// The tables live in migrations-libsql/012_bot_tables.sql; this list must match it.
export const RECORD_TABLES = {
  open_loops: {
    required: "item",
    order: "CASE WHEN status = 'Done' THEN 1 ELSE 0 END, due IS NULL, due, created_at, id",
    columns: { item: "text", status: "text", type: "text", bot: "text", priority: "text", due: "date", notes: "long" },
  },
  sell_items: {
    required: "item",
    order: "created_at, id",
    columns: {
      item: "text",
      category: "text",
      status: "text",
      platform: "text",
      asking_cents: "cents",
      floor_cents: "cents",
      listing_link: "text",
      sold_date: "date",
      sold_cents: "cents",
      notes: "long",
    },
  },
  dream_items: {
    required: "item",
    order: "group_name IS NULL, group_name, created_at, id",
    columns: { item: "text", group_name: "text", status: "text", est_cost_cents: "cents", est_range: "text", notes: "long" },
  },
  ideas: {
    required: "idea",
    order: "added IS NULL, added DESC, created_at DESC, id",
    columns: {
      idea: "text",
      category: "text",
      status: "text",
      summary: "long",
      open_questions: "long",
      verdict: "long",
      added: "date",
    },
  },
  budget_limits: {
    required: "category",
    order: "group_name IS NULL, group_name, coalesce(parent, category), parent IS NOT NULL, category, id",
    columns: {
      category: "text",
      group_name: "text",
      parent: "text",
      monthly_limit_cents: "cents",
      yearly_limit_cents: "cents",
      weekly_cap_cents: "cents",
      notes: "long",
    },
  },
};

export const RECORDS_BATCH_LIMIT = 100;
export const RECORDS_BODY_LIMIT = 1024 * 1024;
const ID_PATTERN = /^[A-Za-z0-9._:-]{1,100}$/;
const TEXT_LIMIT = { text: 500, long: 20000 };
const MAX_CENTS = 1e13;
const SESSION_NAME = "Joe";

function tableSpec(table) {
  return typeof table === "string" && Object.prototype.hasOwnProperty.call(RECORD_TABLES, table) ? RECORD_TABLES[table] : null;
}

// One value for one column: { ok, value } with null for empty. Text is trimmed.
function readValue(kind, raw) {
  if (raw === null || raw === "") return { ok: true, value: null };
  if (kind === "cents") {
    if (!Number.isSafeInteger(raw) || raw < 0 || raw > MAX_CENTS) return { ok: false };
    return { ok: true, value: raw };
  }
  if (typeof raw !== "string") return { ok: false };
  const text = raw.trim();
  if (kind === "date") return isCalendarDate(text) ? { ok: true, value: text } : { ok: false };
  if (text.length > TEXT_LIMIT[kind]) return { ok: false };
  return { ok: true, value: text || null };
}

/** Checks a whole POST body. Errors name the item index and field, never the value. */
export function parseRecordsBody(spec, body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, fields: ["body"] };
  const fields = [];
  for (const key of Object.keys(body)) if (key !== "upsert" && key !== "delete") fields.push(key);
  const upsert = body.upsert == null ? [] : body.upsert;
  const remove = body.delete == null ? [] : body.delete;
  if (!Array.isArray(upsert)) fields.push("upsert");
  if (!Array.isArray(remove)) fields.push("delete");
  if (fields.length) return { ok: false, fields };
  if (!upsert.length && !remove.length) return { ok: false, fields: ["body"] };
  if (upsert.length + remove.length > RECORDS_BATCH_LIMIT) return { ok: false, fields: ["body"], detail: `At most ${RECORDS_BATCH_LIMIT} items per post.` };

  const rows = [];
  const seen = new Set();
  upsert.forEach((item, index) => {
    const at = `upsert[${index}]`;
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      fields.push(at);
      return;
    }
    const values = {};
    for (const [key, raw] of Object.entries(item)) {
      if (key === "id") continue;
      const kind = spec.columns[key];
      if (!kind) {
        fields.push(`${at}.${key}`);
        continue;
      }
      const read = readValue(kind, raw);
      if (!read.ok) fields.push(`${at}.${key}`);
      else values[key] = read.value;
    }
    let id = "";
    if (item.id != null) {
      if (typeof item.id !== "string" || !ID_PATTERN.test(item.id)) fields.push(`${at}.id`);
      else id = item.id;
    }
    if (id && seen.has(id)) fields.push(`${at}.id`);
    if (id) seen.add(id);
    // The required field may be left out when updating, but never cleared.
    if (Object.prototype.hasOwnProperty.call(values, spec.required) && values[spec.required] == null) {
      fields.push(`${at}.${spec.required}`);
    }
    rows.push({ at, id, values });
  });
  const ids = [];
  remove.forEach((id, index) => {
    if (typeof id !== "string" || !ID_PATTERN.test(id)) fields.push(`delete[${index}]`);
    else ids.push(id);
  });
  if (fields.length) return { ok: false, fields: [...new Set(fields)] };
  return { ok: true, rows, ids };
}

async function inTransaction(client, work) {
  const tx = await client.transaction("write");
  try {
    const result = await work(tx);
    if (result.status === 200) await tx.commit();
    else await tx.rollback();
    return result;
  } catch (error) {
    try {
      await tx.rollback();
    } catch {
      // Already closed.
    }
    throw error;
  } finally {
    tx.close();
  }
}

async function writeRows(client, table, spec, parsed, who, now) {
  return inTransaction(client, async (tx) => {
    const saved = [];
    const missing = [];
    for (const row of parsed.rows) {
      const found = row.id ? await tx.execute({ sql: `SELECT id FROM ${table} WHERE id = ?`, args: [row.id] }) : { rows: [] };
      const names = Object.keys(row.values);
      if (found.rows[0]) {
        const sets = [...names.map((name) => `${name} = ?`), "updated_at = ?", "updated_by = ?"];
        await tx.execute({
          sql: `UPDATE ${table} SET ${sets.join(", ")} WHERE id = ?`,
          args: [...names.map((name) => row.values[name]), now, who, row.id],
        });
        saved.push({ id: row.id, created: false });
        continue;
      }
      if (row.values[spec.required] == null) {
        missing.push(`${row.at}.${spec.required}`);
        continue;
      }
      const id = row.id || randomUUID();
      const cols = [...names, "id", "created_at", "updated_at", "updated_by"];
      await tx.execute({
        sql: `INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`,
        args: [...names.map((name) => row.values[name]), id, now, now, who],
      });
      saved.push({ id, created: true });
    }
    if (missing.length) return { status: 400, body: { fields: missing } };
    const deleted = [];
    for (const id of parsed.ids) {
      const gone = await tx.execute({ sql: `DELETE FROM ${table} WHERE id = ?`, args: [id] });
      if (gone.rowsAffected > 0) deleted.push(id);
    }
    return { status: 200, body: { saved, deleted } };
  });
}

/** Rows of one table, in its own order. Used by the connector's list_records. */
export async function readRecords(client, table) {
  const spec = tableSpec(table);
  if (!spec) return { status: 404, body: { detail: "no such table" } };
  const result = await client.execute(`SELECT * FROM ${table} ORDER BY ${spec.order}`);
  return { status: 200, body: { rows: result.rows.map((row) => ({ ...row })) } };
}

/** Checks and saves a { upsert, delete } body for one table, in one transaction. Used by the connector's save_records. */
export async function saveRecords(client, table, body, who, now) {
  const spec = tableSpec(table);
  if (!spec) return { status: 404, body: { detail: "no such table" } };
  const parsed = parseRecordsBody(spec, body);
  if (!parsed.ok) return { status: 400, body: parsed.detail ? { fields: parsed.fields, detail: parsed.detail } : { fields: parsed.fields } };
  try {
    return await writeRows(client, table, spec, parsed, who, now);
  } catch (error) {
    if (isConstraint(error)) return { status: 409, body: { detail: "That would break a rule on the table (for example a repeated category)." } };
    throw error;
  }
}

function readBody(rawBody) {
  if (typeof rawBody !== "string" || Buffer.byteLength(rawBody, "utf8") > RECORDS_BODY_LIMIT) return null;
  try {
    return { value: JSON.parse(rawBody) };
  } catch {
    return null;
  }
}

function isConstraint(error) {
  return /constraint/i.test(String((error && (error.code || error.message)) || ""));
}

/**
 * GET or POST /api/records/<table>. A bearer token must hold the records role; without one, Joe's session is checked.
 * input: { method, table, rawBody, headers, env, now, client?, store, limiter, ip, limit?, windowMs? }
 */
export async function handleRecords(input = {}) {
  const env = input.env || process.env;
  const headers = input.headers instanceof Headers ? input.headers : new Headers(input.headers || {});
  const now = typeof input.now === "number" ? input.now : Date.now();
  const opened = input.client ? null : await openBotClient(env);
  const client = input.client || opened;
  if (!client) return { status: 503, body: { detail: "unavailable" } };
  try {
    let who;
    if (headers.has("authorization")) {
      if (!bearerToken(headers)) return { status: 401, body: { detail: "authentication required" } };
      const principal = await findPrincipal(client, bearerToken(headers));
      if (!principal) return { status: 401, body: { detail: "authentication required" } };
      const limit = Number.isInteger(input.limit) ? input.limit : INGEST_RATE_LIMIT;
      const windowMs = Number.isInteger(input.windowMs) ? input.windowMs : INGEST_RATE_WINDOW_MS;
      const rate = await hitRate(client, principal.id, now, limit, windowMs);
      if (rate.limited) return { status: 429, body: { detail: "Too many requests." }, retryAfter: rate.retryAfter };
      if (principal.role !== RECORDS_ROLE) return { status: 403, body: { detail: "not allowed" } };
      who = principal.displayName;
    } else {
      const gate = await requireTasks(headers, env, input.store, input.limiter, now, input.ip);
      if (gate.blocked) return gate.blocked;
      if (gate.result) return gate.result;
      who = SESSION_NAME;
    }
    const spec = tableSpec(input.table);
    if (!spec) return { status: 404, body: { detail: "no such table" } };
    if (input.method === "GET") {
      const result = await client.execute(`SELECT * FROM ${input.table} ORDER BY ${spec.order}`);
      return { status: 200, body: { rows: result.rows.map((row) => ({ ...row })) } };
    }
    if (input.method !== "POST") return { status: 405, body: { detail: "method not allowed" } };
    const body = readBody(input.rawBody);
    if (!body) return { status: 400, body: { fields: ["body"] } };
    const parsed = parseRecordsBody(spec, body.value);
    if (!parsed.ok) return { status: 400, body: parsed.detail ? { fields: parsed.fields, detail: parsed.detail } : { fields: parsed.fields } };
    try {
      return await writeRows(client, input.table, spec, parsed, who, now);
    } catch (error) {
      if (isConstraint(error)) return { status: 409, body: { detail: "That would break a rule on the table (for example a repeated category)." } };
      throw error;
    }
  } catch {
    return { status: 503, body: { detail: "unavailable" } };
  } finally {
    if (opened) opened.close();
  }
}
