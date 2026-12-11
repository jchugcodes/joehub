import { createHash } from "node:crypto";
import { chmod, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { applyKeyPrefix, readKeyPrefix } from "../lib/keys.mjs";
import { assertReadCommand } from "./tasks-export.mjs";

// JC/JD: Jobs are one JSON list at joehub:jobs:list. Each job document carries its own history (events), contacts,
// messages, blockers and, for found roles, the Scout source and review status, so that one key is everything Jobs stores.
// The export reads that one key (a GET) and writes a snapshot file only Joe can read. It never writes to Upstash.

function readArgs(argv) {
  const args = { out: "", url: "", token: "", ok: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--i-have-joes-ok") args.ok = true;
    else if (arg === "--out" || arg === "--url" || arg === "--token") {
      args[arg.slice(2)] = argv[i + 1] || "";
      i += 1;
    } else if (/^--(out|url|token)=/.test(arg)) args[arg.slice(2, arg.indexOf("="))] = arg.slice(arg.indexOf("=") + 1);
    else throw new Error(`refusing to export: unknown argument ${arg}`);
  }
  return args;
}

export async function exportJobs({ url, token, prefixEnv, out }) {
  const prefix = readKeyPrefix(prefixEnv);
  if (!prefix.ok) throw new Error("refusing to export: key prefix is invalid");
  if (!url || !token) throw new Error("refusing to export: Upstash credentials are missing");
  const args = ["GET", applyKeyPrefix(prefix.prefix, "joehub:jobs:list")];
  assertReadCommand(args);
  let raw;
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(args),
    });
    if (!response.ok) throw new Error("read");
    const payload = await response.json();
    if (!payload || Object.prototype.hasOwnProperty.call(payload, "error")) throw new Error("read");
    raw = payload.result;
  } catch {
    throw new Error("refusing to export: Upstash read failed");
  }
  let jobs = [];
  if (raw != null) {
    try {
      jobs = JSON.parse(raw);
    } catch {
      throw new Error("refusing to export: the jobs list was not JSON");
    }
    if (!Array.isArray(jobs)) throw new Error("refusing to export: the jobs list was not a list");
  }
  if (jobs.some((job) => !job || typeof job !== "object" || Array.isArray(job) || typeof job.id !== "string" || !job.id)) {
    throw new Error("refusing to export: a job in the list is malformed");
  }
  jobs.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const snapshot = { kind: "joehub-jobs-snapshot", version: 1, prefix: prefix.prefix, jobs };
  const text = `${JSON.stringify(snapshot, null, 2)}\n`;
  await writeFile(out, text, { mode: 0o600, flag: "w" });
  await chmod(out, 0o600);
  return { jobs: jobs.length, sha256: createHash("sha256").update(text).digest("hex"), out };
}

export async function runExport(argv, env = process.env, io = {}) {
  const args = readArgs(argv);
  if (!args.ok) throw new Error("refusing to export: Joe's OK is required");
  if (!args.out) throw new Error("refusing to export: snapshot path is missing");
  const result = await exportJobs({
    url: args.url || env.UPSTASH_REDIS_REST_URL || "",
    token: args.token || env.UPSTASH_REDIS_REST_TOKEN || "",
    prefixEnv: env,
    out: args.out,
  });
  (io.stdout || ((text) => process.stdout.write(text)))(`jobs ${result.jobs}\nsha256 ${result.sha256}\n`);
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runExport(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : "refusing to export"}\n`);
    process.exitCode = 1;
  });
}
