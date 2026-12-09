import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { createClient } from "@libsql/client";
import { journalSnapshot } from "../lib/journal.mjs";
import { localLibsqlUrl, readLibsqlConfig, remoteLibsqlUrl } from "../lib/libsql-config.mjs";
import { createSqliteStore } from "../lib/store-sqlite.mjs";

const QUIET = { VERCEL_ENV: "production" };

function same(left, right) {
  try {
    assert.deepEqual(left, right);
    return true;
  } catch {
    return false;
  }
}

/** Compares the snapshot with what the libSQL store serves: the same ids, the same documents, the same order. */
export async function verifyJournal(snapshot, client) {
  const source = journalSnapshot(snapshot.entries || []).entries;
  const target = (await createSqliteStore({ client, env: QUIET }).listJournalEntries()).entries;
  const bad = new Set();
  const byId = new Map(target.map((entry) => [entry.id, entry]));
  for (const entry of source) if (!byId.has(entry.id) || !same(entry, byId.get(entry.id))) bad.add(entry.id);
  const sourceIds = new Set(source.map((entry) => entry.id));
  for (const entry of target) if (!sourceIds.has(entry.id)) bad.add(entry.id);
  if (!same(source.map((entry) => entry.id), target.map((entry) => entry.id))) for (const id of [...sourceIds, ...byId.keys()]) bad.add(id);
  return { ok: bad.size === 0, entries: source.length, ids: [...bad].sort() };
}

export function formatVerifyReport(result) {
  const lines = [result.ok ? "PASS" : "FAIL", `entries ${result.entries}`];
  if (!result.ok) lines.push(`ids ${result.ids.join(" ")}`.trimEnd());
  return `${lines.join("\n")}\n`;
}

export async function runVerify(argv, env = process.env, io = {}) {
  let snapshotPath = "";
  let url = "";
  let test = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--test") test = true;
    else if (arg === "--snapshot") snapshotPath = argv[++i] || "";
    else if (arg === "--url") url = argv[++i] || "";
    else throw new Error(`refusing to verify: unknown argument ${arg}`);
  }
  if (!snapshotPath) throw new Error("refusing to verify: snapshot path is missing");
  const config = readLibsqlConfig(env);
  const target = String(url || config.url).trim();
  if (!target) throw new Error("refusing to verify: libSQL URL is missing");
  if (!test && localLibsqlUrl(target)) throw new Error("refusing to verify: :memory: and file: URLs need --test");
  if (!localLibsqlUrl(target) && !remoteLibsqlUrl(target)) throw new Error("refusing to verify: libSQL URL must be a remote libsql:// or https:// database");
  if (remoteLibsqlUrl(target) && !config.authToken) throw new Error("refusing to verify: libSQL auth token is missing");
  let snapshot;
  try {
    snapshot = JSON.parse(await readFile(snapshotPath, "utf8"));
  } catch {
    throw new Error("refusing to verify: snapshot is not a journal export");
  }
  if (!snapshot || snapshot.kind !== "joehub-journal-snapshot") throw new Error("refusing to verify: snapshot is not a journal export");
  const client = createClient({ url: target, ...(config.authToken ? { authToken: config.authToken } : {}) });
  try {
    const result = await verifyJournal(snapshot, client);
    (io.stdout || ((text) => process.stdout.write(text)))(formatVerifyReport(result));
    if (!result.ok && io.exitCode !== false) process.exitCode = 1;
    return result;
  } finally {
    client.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runVerify(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : "refusing to verify"}\n`);
    process.exitCode = 1;
  });
}
