import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { createClient } from "@libsql/client";
import { countByStage, filterJobs, inboxBucket, jobsSnapshot, pipelineJobs, JOB_STAGES } from "../lib/jobs.mjs";
import { localLibsqlUrl, readLibsqlConfig, remoteLibsqlUrl } from "../lib/libsql-config.mjs";
import { createSqliteStore } from "../lib/store-sqlite.mjs";

const QUIET = { VERCEL_ENV: "production" };
// A fixed day, so the inbox comparison does not depend on when verify runs.
const DAY = "2026-12-11";

function same(left, right) {
  try {
    assert.deepEqual(left, right);
    return true;
  } catch {
    return false;
  }
}

/**
 * Compares the snapshot with what the libSQL store serves: the same ids, the same documents (so the same history,
 * contacts, messages and Scout fields), the same order, and the same pipeline, filter, count and inbox views.
 */
export async function verifyJobs(snapshot, client) {
  const sourceAll = jobsSnapshot(snapshot.jobs || []).jobs;
  const targetAll = (await createSqliteStore({ client, env: QUIET }).listJobs()).jobs;
  const bad = new Set();
  const byId = new Map(targetAll.map((job) => [job.id, job]));
  for (const job of sourceAll) if (!byId.has(job.id) || !same(job, byId.get(job.id))) bad.add(job.id);
  const sourceIds = new Set(sourceAll.map((job) => job.id));
  for (const job of targetAll) if (!sourceIds.has(job.id)) bad.add(job.id);
  if (!same(sourceAll.map((job) => job.id), targetAll.map((job) => job.id))) for (const id of [...sourceIds, ...byId.keys()]) bad.add(id);
  const views = [];
  const view = (name, left, right) => {
    if (!same(left, right)) views.push(name);
  };
  const pipelineS = pipelineJobs(sourceAll);
  const pipelineT = pipelineJobs(targetAll);
  view("pipeline", pipelineS.map((job) => job.id), pipelineT.map((job) => job.id));
  view("stage counts", countByStage(pipelineS), countByStage(pipelineT));
  for (const stage of JOB_STAGES) {
    for (const outcome of ["", "open"]) {
      view(`filter ${stage}/${outcome || "any"}`, filterJobs(pipelineS, { stage, outcome }).map((job) => job.id), filterJobs(pipelineT, { stage, outcome }).map((job) => job.id));
    }
  }
  view("inbox", sourceAll.map((job) => [job.id, inboxBucket(job, DAY)]), targetAll.map((job) => [job.id, inboxBucket(job, DAY)]));
  view("history", sourceAll.map((job) => [job.id, job.events || []]), targetAll.map((job) => [job.id, job.events || []]));
  return { ok: bad.size === 0 && views.length === 0, jobs: sourceAll.length, ids: [...bad].sort(), views };
}

export function formatVerifyReport(result) {
  const lines = [result.ok ? "PASS" : "FAIL", `jobs ${result.jobs}`];
  if (!result.ok) {
    lines.push(`ids ${result.ids.join(" ")}`.trimEnd());
    if (result.views.length) lines.push(`views ${result.views.join(", ")}`);
  }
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
    else if (arg.startsWith("--snapshot=")) snapshotPath = arg.slice("--snapshot=".length);
    else if (arg.startsWith("--url=")) url = arg.slice("--url=".length);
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
    throw new Error("refusing to verify: snapshot is not a jobs export");
  }
  if (!snapshot || snapshot.kind !== "joehub-jobs-snapshot" || !Array.isArray(snapshot.jobs)) throw new Error("refusing to verify: snapshot is not a jobs export");
  const client = createClient({ url: target, ...(config.authToken ? { authToken: config.authToken } : {}) });
  try {
    const result = await verifyJobs(snapshot, client);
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
