import { requireTasks } from "./api.mjs";
import { openBotClient as openClient } from "./bot-auth.mjs";
import { sortTables } from "./data-display.mjs";

// DV: a read-only look at every libSQL table, for Joe's session only. Bot tokens never reach it.

export const DATA_PAGE_LIMIT = 50;
export const DATA_PAGE_MAX = 200;
export const HIDDEN_VALUE = "hidden";

// A column whose name looks like a credential is never sent, and neither is any idempotency key or request fingerprint.
const SECRET_COLUMN = /token|hash|secret|password|key_sha|sha\d|idempoten|fingerprint/i;
const IDEMPOTENCY_TABLE = /idem/i;

export function isSecretColumn(table, column) {
  if (SECRET_COLUMN.test(column)) return true;
  return IDEMPOTENCY_TABLE.test(table) && /^key$/i.test(column);
}

function quoteIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

async function tableNames(client) {
  const result = await client.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'");
  return result.rows.map((row) => String(row.name));
}

function readCount(value) {
  const count = Number(value);
  return Number.isFinite(count) ? count : 0;
}

/** JSON-safe value for one cell. */
function cell(value) {
  if (value == null) return null;
  if (typeof value === "bigint") return Number.isSafeInteger(Number(value)) ? Number(value) : String(value);
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return `(binary, ${value.byteLength} bytes)`;
  return value;
}

/** Reads ?offset= and ?limit=. Bad or missing values fall back to the first page of 50; limit is capped at 200. */
export function readPaging(search) {
  const params = search instanceof URLSearchParams ? search : new URLSearchParams(String(search || ""));
  const offset = Number.parseInt(params.get("offset") || "", 10);
  const limit = Number.parseInt(params.get("limit") || "", 10);
  return {
    offset: Number.isSafeInteger(offset) && offset > 0 ? offset : 0,
    limit: Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, DATA_PAGE_MAX) : DATA_PAGE_LIMIT,
  };
}

async function listTables(client) {
  const names = await tableNames(client);
  const tables = [];
  for (const name of names) {
    const count = await client.execute(`SELECT count(*) AS n FROM ${quoteIdent(name)}`);
    tables.push({ name, rows: readCount(count.rows[0]?.n) });
  }
  return { status: 200, body: { tables: sortTables(tables) } };
}

async function readTable(client, name, paging) {
  const names = await tableNames(client);
  const table = names.find((known) => known === name);
  if (!table) return { status: 404, body: { detail: "no such table" } };
  const quoted = quoteIdent(table);
  const info = await client.execute(`PRAGMA table_info(${quoted})`);
  const all = info.rows.map((row) => String(row.name));
  const hidden = new Set(all.filter((column) => isSecretColumn(table, column)));
  const count = await client.execute(`SELECT count(*) AS n FROM ${quoted}`);
  const total = readCount(count.rows[0]?.n);
  // Secret columns are never selected; the page shows them as "hidden" so Joe can see they exist.
  const visible = all.filter((column) => !hidden.has(column));
  const select = visible.length ? visible.map(quoteIdent).join(", ") : "1 AS _";
  const result = await client.execute({ sql: `SELECT ${select} FROM ${quoted} ORDER BY rowid LIMIT ? OFFSET ?`, args: [paging.limit, paging.offset] });
  const rows = result.rows.map((row) => {
    const out = {};
    for (const column of all) out[column] = hidden.has(column) ? HIDDEN_VALUE : cell(row[column]);
    return out;
  });
  return {
    status: 200,
    body: { name: table, columns: all.map((column) => ({ name: column, hidden: hidden.has(column) })), rows, total, offset: paging.offset, limit: paging.limit },
  };
}

/**
 * GET /api/data/tables and GET /api/data/tables/<name>. Joe's session only: any Authorization header is refused.
 * input: { table?, search?, headers, env, now, client?, store, limiter, ip }
 */
export async function handleData(input = {}) {
  const env = input.env || process.env;
  const headers = input.headers instanceof Headers ? input.headers : new Headers(input.headers || {});
  const now = typeof input.now === "number" ? input.now : Date.now();
  if (headers.has("authorization")) return { status: 401, body: { detail: "authentication required" } };
  const gate = await requireTasks(headers, env, input.store, input.limiter, now, input.ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  const opened = input.client ? null : await openClient(env);
  const client = input.client || opened;
  if (!client) return { status: 503, body: { detail: "not connected" } };
  try {
    if (input.table == null) return await listTables(client);
    return await readTable(client, String(input.table), readPaging(input.search));
  } catch {
    return { status: 503, body: { detail: "unavailable" } };
  } finally {
    if (opened) opened.close();
  }
}
