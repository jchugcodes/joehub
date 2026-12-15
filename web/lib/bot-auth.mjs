import { createHash, timingSafeEqual } from "node:crypto";
import { createClient } from "@libsql/client";
import { readLibsqlConfig } from "./libsql-config.mjs";

// Shared by the ingest endpoints and the connector (/api/mcp): role tokens, the per-bot rate limit and the activity log.
// Tokens are checked against principals and principal_roles in libSQL. Only the token's hash is stored.

const DUMMY_HASH = "0".repeat(64);

export const BOT_RATE_LIMIT = 60;
export const BOT_RATE_WINDOW_MS = 60 * 1000;

// Tokens made before roles existed have no role stored. Their principal maps to one here, so no data changes and no
// token is reissued. A stored role (including "" for a revoked principal) always wins over this map.
const LEGACY_ROLES = { Cato: "task-writer", Archer: "investments-feed" };

export function principalRole(row) {
  if (row.role != null) return String(row.role);
  return LEGACY_ROLES[String(row.name)] || "";
}

export function tokenDigest(token) {
  return createHash("sha256").update(String(token), "utf8").digest("hex");
}

export function hashesEqual(left, right) {
  const a = Buffer.from(String(left), "utf8");
  const b = Buffer.from(String(right), "utf8");
  if (a.length !== b.length) {
    timingSafeEqual(Buffer.from(DUMMY_HASH), Buffer.from(DUMMY_HASH));
    return false;
  }
  return timingSafeEqual(a, b);
}

export function utcStamp(now) {
  return new Date(now).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** The token from `Authorization: Bearer <token>`, or "". */
export function bearerToken(headers) {
  const trimmed = String(headers.get("authorization") || "").trim();
  if (!/^Bearer\s+\S+$/i.test(trimmed)) return "";
  const token = trimmed.slice(trimmed.indexOf(" ") + 1).trim();
  if (!token || token.length > 500) return "";
  return token;
}

export async function openBotClient(env) {
  const { url, authToken } = readLibsqlConfig(env);
  if (!url) return null;
  try {
    return createClient({ url, ...(authToken ? { authToken } : {}) });
  } catch {
    return null;
  }
}

/** The principal a presented token belongs to, or null. */
export async function findPrincipal(client, presented) {
  if (!presented || typeof presented !== "string" || presented.length > 500) return null;
  const digest = tokenDigest(presented);
  const found = await client.execute({
    sql: `SELECT p.id, p.name, p.kind, p.owner_name, p.token_sha256, r.role, r.display_name
          FROM principals p LEFT JOIN principal_roles r ON r.principal_id = p.id
          WHERE p.token_sha256 = ?`,
    args: [digest],
  });
  const row = found.rows[0];
  const stored = row ? String(row.token_sha256) : DUMMY_HASH;
  const matches = hashesEqual(digest, stored);
  if (!row || !matches) return null;
  return {
    id: String(row.id),
    name: String(row.name),
    kind: String(row.kind),
    ownerName: row.owner_name == null ? "" : String(row.owner_name),
    role: principalRole(row),
    displayName: row.display_name ? String(row.display_name) : String(row.name),
  };
}

function retryAfterSeconds(now, windowMs) {
  const remain = windowMs - (now % windowMs);
  return Math.max(1, Math.ceil(remain / 1000));
}

/** Counts one request for the principal in the current window. Ingest and the connector share the same count. */
export async function hitRate(client, principalId, now, limit = BOT_RATE_LIMIT, windowMs = BOT_RATE_WINDOW_MS) {
  const windowStart = now - (now % windowMs);
  const result = await client.execute({
    sql: `INSERT INTO ingest_rate (principal_id, window_start, hits)
          VALUES (?, ?, 1)
          ON CONFLICT(principal_id, window_start) DO UPDATE SET hits = hits + 1
          RETURNING hits`,
    args: [principalId, windowStart],
  });
  let hits = Number(result.rows[0] && result.rows[0].hits);
  if (!Number.isInteger(hits)) {
    const again = await client.execute({
      sql: "SELECT hits FROM ingest_rate WHERE principal_id = ? AND window_start = ?",
      args: [principalId, windowStart],
    });
    hits = Number(again.rows[0] && again.rows[0].hits);
  }
  if (hits > limit) return { limited: true, retryAfter: retryAfterSeconds(now, windowMs) };
  return { limited: false };
}

/** One row in bot_activity for a bot write. */
export async function recordBotActivity(client, botName, action, detail, now) {
  await client.execute({
    sql: `INSERT INTO bot_activity (
            id, notion_id, migrated_on, last_modified_by, last_modified_at,
            bot_name, action, occurred_at, detail
          ) VALUES (?, NULL, NULL, ?, ?, ?, ?, ?, ?)`,
    args: [globalThis.crypto.randomUUID(), botName, utcStamp(now), botName, action, utcStamp(now), detail],
  });
}
