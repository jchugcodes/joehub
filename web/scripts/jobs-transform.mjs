import { createHash } from "node:crypto";
import { chmod, readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { JOB_OUTCOMES, JOB_STAGES } from "../lib/jobs.mjs";

// Rows match web/lib/store-sqlite.mjs: the job JSON is the body, and web_id and created_at come from it.
// Jobs use one table, jobs_docs (009_jobs.sql). History, contacts, messages, blockers and the Scout inbox fields
// all live inside the job document, so nothing else needs a row.

const JOB_ID = /^job-[A-Za-z0-9._:-]{1,70}$/;

export function transformJobsSnapshot(snapshot) {
  if (!snapshot || snapshot.kind !== "joehub-jobs-snapshot" || !Array.isArray(snapshot.jobs)) {
    throw new Error("refusing to transform: snapshot is not a jobs export");
  }
  const seen = new Set();
  const jobs = snapshot.jobs.map((job) => {
    if (
      !job ||
      typeof job !== "object" ||
      Array.isArray(job) ||
      typeof job.id !== "string" ||
      !JOB_ID.test(job.id) ||
      typeof job.company !== "string" ||
      !job.company ||
      typeof job.title !== "string" ||
      !job.title ||
      !JOB_STAGES.includes(job.stage) ||
      (job.outcome != null && !JOB_OUTCOMES.includes(job.outcome)) ||
      !Number.isSafeInteger(job.createdAt) ||
      (job.events != null && !Array.isArray(job.events))
    ) {
      throw new Error("refusing to transform: a job is incomplete");
    }
    if (seen.has(job.id)) throw new Error("refusing to transform: duplicate job");
    seen.add(job.id);
    return { web_id: job.id, body: JSON.stringify(job), created_at: job.createdAt };
  });
  return { kind: "joehub-jobs-rows", version: 1, jobs };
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
    throw new Error("refusing to transform: snapshot is not a jobs export");
  }
  const rows = transformJobsSnapshot(snapshot);
  const text = `${JSON.stringify(rows, null, 2)}\n`;
  await writeFile(out, text, { mode: 0o600, flag: "w" });
  await chmod(out, 0o600);
  const sha256 = createHash("sha256").update(text).digest("hex");
  (io.stdout || ((chunk) => process.stdout.write(chunk)))(`jobs ${rows.jobs.length}\nsha256 ${sha256}\n`);
  return { rows, sha256, out };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runTransform(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : "refusing to transform"}\n`);
    process.exitCode = 1;
  });
}
