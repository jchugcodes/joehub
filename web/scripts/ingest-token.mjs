import { randomBytes, randomUUID } from "node:crypto";
import { createClient } from "@libsql/client";
import { pathToFileURL } from "node:url";
import { INGEST_ROLES, tokenDigest } from "../lib/ingest.mjs";
import { readLibsqlConfig } from "../lib/libsql-config.mjs";
import { isFileOrMemoryUrl, migrateLibsql, utcStamp } from "./libsql-migrate.mjs";

const NAMES = { ledger: "Ledger", scout: "Scout", cato: "Cato", archer: "Archer" };

function remoteLibsqlUrl(value) {
  if (!value || value === ":memory:" || String(value).toLowerCase().startsWith("file:")) return false;
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "libsql:" && url.protocol !== "https:") return false;
  return url.hostname.length > 0;
}

export function assertIngestUrl(url, { test = false } = {}) {
  const value = String(url || "").trim();
  if (!value) throw new Error("refusing to mint: libSQL URL is missing");
  if (test) {
    if (!isFileOrMemoryUrl(value)) throw new Error("refusing to mint: --test is only for :memory: and file: URLs");
    return;
  }
  if (!remoteLibsqlUrl(value)) {
    throw new Error("refusing to mint: libSQL URL must be a remote libsql:// or https:// database");
  }
}

export function principalName(value) {
  const name = NAMES[String(value || "").trim().toLowerCase()];
  if (!name) throw new Error("refusing to mint: principal must be ledger, scout, cato, or archer");
  return name;
}

const DISPLAY_NAME = /^[A-Za-z][A-Za-z0-9 _-]{0,39}$/;

export function roleName(value) {
  const role = String(value || "").trim();
  if (!INGEST_ROLES.includes(role)) throw new Error(`refusing to mint: role must be one of ${INGEST_ROLES.join(", ")}`);
  return role;
}

export function displayName(value) {
  const name = String(value || "").trim();
  if (!DISPLAY_NAME.test(name)) throw new Error("refusing to mint: name must be 1 to 40 letters, numbers, spaces, dashes or underscores, starting with a letter");
  return name;
}

export function newIngestToken() {
  return `jht_${randomBytes(32).toString("base64url")}`;
}

export async function mintIngestToken(client, principal, now = new Date()) {
  const name = principalName(principal);
  const token = newIngestToken();
  const digest = tokenDigest(token);
  const stamp = utcStamp(now);
  const existing = await client.execute({
    sql: "SELECT id FROM principals WHERE name = ?",
    args: [name],
  });
  if (existing.rows[0]) {
    await client.execute({
      sql: `UPDATE principals
            SET token_sha256 = ?, last_modified_by = ?, last_modified_at = ?
            WHERE name = ?`,
      args: [digest, "system", stamp, name],
    });
    // A principal revoked earlier gets its old role back from the name map.
    await client.execute({ sql: "DELETE FROM principal_roles WHERE principal_id = ? AND role = ''", args: [existing.rows[0].id] });
  } else {
    await client.execute({
      sql: `INSERT INTO principals (
              id, notion_id, migrated_on, last_modified_by, last_modified_at,
              name, kind, owner_name, token_sha256
            ) VALUES (?, NULL, NULL, 'system', ?, ?, ?, ?, ?)`,
      args: [randomUUID(), stamp, name, name === "Archer" ? "bot" : "owner", name === "Archer" ? null : name, digest],
    });
  }
  return token;
}

/** BR: a token for a role, shown under a display name. A new name makes a bot principal; an existing name is rotated and given the role. */
export async function mintRoleToken(client, role, name, now = new Date()) {
  const cleanRole = roleName(role);
  const cleanName = displayName(name);
  const token = newIngestToken();
  const digest = tokenDigest(token);
  const stamp = utcStamp(now);
  const existing = await client.execute({ sql: "SELECT id FROM principals WHERE name = ?", args: [cleanName] });
  let id = existing.rows[0] ? String(existing.rows[0].id) : "";
  if (id) {
    await client.execute({
      sql: "UPDATE principals SET token_sha256 = ?, last_modified_by = 'system', last_modified_at = ? WHERE id = ?",
      args: [digest, stamp, id],
    });
  } else {
    id = randomUUID();
    await client.execute({
      sql: `INSERT INTO principals (
              id, notion_id, migrated_on, last_modified_by, last_modified_at,
              name, kind, owner_name, token_sha256
            ) VALUES (?, NULL, NULL, 'system', ?, ?, 'bot', NULL, ?)`,
      args: [id, stamp, cleanName, digest],
    });
  }
  await client.execute({
    sql: `INSERT INTO principal_roles (principal_id, role, display_name) VALUES (?, ?, ?)
          ON CONFLICT(principal_id) DO UPDATE SET role = excluded.role, display_name = excluded.display_name`,
    args: [id, cleanRole, cleanName],
  });
  return token;
}

/** BR: stop a token working. The row stays (its history points at it); the token is replaced and the role is emptied. */
export async function revokeIngestToken(client, name, now = new Date()) {
  const cleanName = displayName(name);
  const found = await client.execute({ sql: "SELECT id FROM principals WHERE name = ?", args: [cleanName] });
  if (!found.rows[0]) throw new Error(`refusing to revoke: no token named ${cleanName}`);
  const id = String(found.rows[0].id);
  await client.execute({
    sql: "UPDATE principals SET token_sha256 = ?, last_modified_by = 'system', last_modified_at = ? WHERE id = ?",
    args: [tokenDigest(newIngestToken()), utcStamp(now), id],
  });
  await client.execute({
    sql: `INSERT INTO principal_roles (principal_id, role, display_name) VALUES (?, '', ?)
          ON CONFLICT(principal_id) DO UPDATE SET role = ''`,
    args: [id, cleanName],
  });
}

function readArgs(argv) {
  let url = readLibsqlConfig(process.env).url;
  let principal = "";
  let role = "";
  let name = "";
  let revoke = false;
  let test = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--test") test = true;
    else if (arg === "--url") {
      url = argv[i + 1] || "";
      i += 1;
    } else if (arg.startsWith("--url=")) url = arg.slice("--url=".length);
    else if (arg === "--principal") {
      principal = argv[i + 1] || "";
      i += 1;
    } else if (arg.startsWith("--principal=")) principal = arg.slice("--principal=".length);
    else if (arg === "--role") {
      role = argv[i + 1] || "";
      i += 1;
    } else if (arg.startsWith("--role=")) role = arg.slice("--role=".length);
    else if (arg === "--name") {
      name = argv[i + 1] || "";
      i += 1;
    } else if (arg.startsWith("--name=")) name = arg.slice("--name=".length);
    else if (arg === "--revoke") revoke = true;
    else throw new Error(`refusing to mint: unknown argument ${arg}`);
  }
  return { url, principal, role, name, revoke, test };
}

async function main() {
  const { url, principal, role, name, revoke, test } = readArgs(process.argv.slice(2));
  if (revoke) displayName(name);
  else if (role || name) {
    roleName(role);
    displayName(name);
  } else principalName(principal);
  assertIngestUrl(url, { test });
  const authToken = readLibsqlConfig(process.env).authToken;
  if (!test && !authToken) throw new Error("refusing to mint: libSQL auth token is missing");
  const client = createClient({ url, ...(authToken ? { authToken } : {}) });
  try {
    if (test) await migrateLibsql({ client, url, test: true });
    if (revoke) {
      await revokeIngestToken(client, name);
      process.stdout.write(`revoked ${name}\n`);
    } else {
      const token = role ? await mintRoleToken(client, role, name) : await mintIngestToken(client, principal);
      process.stdout.write(`${token}\n`);
    }
  } finally {
    client.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : "refusing to mint"}\n`);
    process.exitCode = 1;
  });
}
