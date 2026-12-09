import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { createClient } from "@libsql/client";
import { localLibsqlUrl, readLibsqlConfig, remoteLibsqlUrl } from "../lib/libsql-config.mjs";

export async function applyJournalRows(client, rows, { merge = false } = {}) {
  if (!rows || rows.kind !== "joehub-journal-rows" || !Array.isArray(rows.entries)) {
    throw new Error("refusing to import: rows file is not a journal transform");
  }
  const count = await client.execute("SELECT count(*) AS n FROM journal_docs");
  if (Number(count.rows[0].n) > 0 && !merge) throw new Error("refusing to import: target already has journal entries");
  const tx = await client.transaction("write");
  try {
    for (const row of rows.entries) {
      await tx.execute({
        sql: `INSERT INTO journal_docs (web_id, body, created_at) VALUES (?, ?, ?)
              ON CONFLICT(web_id) DO UPDATE SET body = excluded.body, created_at = excluded.created_at`,
        args: [row.web_id, row.body, row.created_at],
      });
    }
    await tx.commit();
  } catch (error) {
    try {
      await tx.rollback();
    } catch {
      // The transaction may already be closed.
    }
    throw error;
  } finally {
    tx.close();
  }
  return { entries: rows.entries.length };
}

export async function runImport(argv, env = process.env, io = {}) {
  let input = "";
  let url = "";
  let test = false;
  let merge = false;
  let ok = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--i-have-joes-ok") ok = true;
    else if (arg === "--test") test = true;
    else if (arg === "--merge") merge = true;
    else if (arg === "--in") input = argv[++i] || "";
    else if (arg === "--url") url = argv[++i] || "";
    else throw new Error(`refusing to import: unknown argument ${arg}`);
  }
  if (!ok) throw new Error("refusing to import: Joe's OK is required");
  if (!input) throw new Error("refusing to import: rows path is missing");
  const config = readLibsqlConfig(env);
  const target = String(url || config.url).trim();
  if (!target) throw new Error("refusing to import: libSQL URL is missing");
  if (!test && !remoteLibsqlUrl(target)) throw new Error("refusing to import: libSQL URL must be a remote libsql:// or https:// database");
  if (test && !localLibsqlUrl(target) && !remoteLibsqlUrl(target)) throw new Error("refusing to import: libSQL URL must be a remote libsql:// or https:// database");
  if (remoteLibsqlUrl(target) && !config.authToken) throw new Error("refusing to import: libSQL auth token is missing");
  let rows;
  try {
    rows = JSON.parse(await readFile(input, "utf8"));
  } catch {
    throw new Error("refusing to import: rows file is not a journal transform");
  }
  const client = createClient({ url: target, ...(config.authToken ? { authToken: config.authToken } : {}) });
  try {
    const result = await applyJournalRows(client, rows, { merge });
    (io.stdout || ((text) => process.stdout.write(text)))(`entries ${result.entries}\n`);
    return result;
  } finally {
    client.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runImport(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : "refusing to import"}\n`);
    process.exitCode = 1;
  });
}
