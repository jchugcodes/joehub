import { createHash } from "node:crypto";
import { chmod, readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

// Rows match web/lib/store-sqlite.mjs: the entry JSON is the body, and web_id and created_at come from it.

export function transformJournalSnapshot(snapshot) {
  if (!snapshot || snapshot.kind !== "joehub-journal-snapshot" || !Array.isArray(snapshot.entries)) {
    throw new Error("refusing to transform: snapshot is not a journal export");
  }
  const seen = new Set();
  const entries = snapshot.entries.map((entry) => {
    if (!entry || typeof entry.id !== "string" || !entry.id || typeof entry.text !== "string" || typeof entry.createdAt !== "number" || typeof entry.day !== "string") {
      throw new Error("refusing to transform: a journal entry is incomplete");
    }
    if (seen.has(entry.id)) throw new Error("refusing to transform: duplicate entry");
    seen.add(entry.id);
    return { web_id: entry.id, body: JSON.stringify(entry), created_at: entry.createdAt };
  });
  return { kind: "joehub-journal-rows", version: 1, entries };
}

export async function runTransform(argv, io = {}) {
  let input = "";
  let out = "";
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--in") input = argv[++i] || "";
    else if (argv[i] === "--out") out = argv[++i] || "";
    else throw new Error(`refusing to transform: unknown argument ${argv[i]}`);
  }
  if (!input || !out) throw new Error("refusing to transform: input and output paths are required");
  let snapshot;
  try {
    snapshot = JSON.parse(await readFile(input, "utf8"));
  } catch {
    throw new Error("refusing to transform: snapshot is not a journal export");
  }
  const rows = transformJournalSnapshot(snapshot);
  const text = `${JSON.stringify(rows, null, 2)}\n`;
  await writeFile(out, text, { mode: 0o600, flag: "w" });
  await chmod(out, 0o600);
  const sha256 = createHash("sha256").update(text).digest("hex");
  (io.stdout || ((chunk) => process.stdout.write(chunk)))(`entries ${rows.entries.length}\nsha256 ${sha256}\n`);
  return { rows, sha256, out };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runTransform(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : "refusing to transform"}\n`);
    process.exitCode = 1;
  });
}
