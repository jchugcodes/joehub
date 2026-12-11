import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createClient } from "@libsql/client";
import { createUpstashStore } from "../lib/store-upstash.mjs";
import { migrateLibsql } from "../scripts/libsql-migrate.mjs";
import { exportJobs, runExport } from "../scripts/jobs-export.mjs";
import { applyJobsRows, runImport } from "../scripts/jobs-import.mjs";
import { runTransform, transformJobsSnapshot } from "../scripts/jobs-transform.mjs";
import { formatVerifyReport, runVerify, verifyJobs } from "../scripts/jobs-verify.mjs";
import { startFakeUpstash } from "./support/fakes.mjs";

// Jobs cutover scripts (Upstash to libSQL). Fictional companies only; nothing here touches real data.
const NOW = Date.parse("2026-12-11T12:00:00-05:00");
const WRITES = new Set(["SET", "DEL", "ZADD", "ZREM", "INCR", "EXPIRE", "GETDEL", "SADD", "MSET", "UNLINK", "HSET"]);
const quiet = { stdout: () => {} };

async function seedUpstash(fake) {
  const upstash = createUpstashStore({ url: fake.url, token: fake.token, env: { VERCEL_ENV: "preview" } });
  const first = await upstash.createJob({ company: "Northwind Traders (example)", title: "Operations Analyst", location: "Remote" }, NOW);
  const second = await upstash.createJob({ company: "Contoso (example)", title: "Data Coordinator", notes: "Second round next week." }, NOW + 5000);
  await upstash.patchJob(first.body.id, { stage: "applied" }, NOW + 9000);
  return [first.body.id, second.body.id];
}

test("jobs cutover: export, transform, import and verify carry every job unchanged", async () => {
  const fake = await startFakeUpstash();
  const dir = await mkdtemp(join(tmpdir(), "jobs-cutover-"));
  const database = `file:${join(dir, "jobs.db")}`;
  try {
    const ids = await seedUpstash(fake);
    const before = fake.commands.length;
    const snapshotPath = join(dir, "snapshot.json");
    const exported = await runExport(["--i-have-joes-ok", "--out", snapshotPath], { UPSTASH_REDIS_REST_URL: fake.url, UPSTASH_REDIS_REST_TOKEN: fake.token }, quiet);
    assert.equal(exported.jobs, 2);
    assert.ok(fake.commands.slice(before).every((args) => !WRITES.has(String(args[0]).toUpperCase())), "export only reads");
    assert.equal((await stat(snapshotPath)).mode & 0o777, 0o600);
    const snapshot = JSON.parse(await readFile(snapshotPath, "utf8"));
    assert.equal(snapshot.kind, "joehub-jobs-snapshot");

    const rowsPath = join(dir, "rows.json");
    const transformed = await runTransform(["--in", snapshotPath, "--out", rowsPath], quiet);
    assert.deepEqual(transformed.rows.jobs.map((row) => row.web_id).sort(), [...ids].sort());

    await migrateLibsql({ url: database, test: true });
    let imported = "";
    await runImport(["--i-have-joes-ok", "--test", "--url", database, "--in", rowsPath], {}, { stdout: (text) => (imported += text) });
    assert.equal(imported, "jobs 2\n");
    await assert.rejects(() => runImport(["--i-have-joes-ok", "--test", "--url", database, "--in", rowsPath], {}, quiet), /already has jobs/);
    await runImport(["--i-have-joes-ok", "--test", "--merge", "--url", database, "--in", rowsPath], {}, quiet);

    const result = await runVerify(["--test", "--snapshot", snapshotPath, "--url", database], {}, { ...quiet, exitCode: false });
    assert.deepEqual(result, { ok: true, jobs: 2, ids: [] });
    assert.equal(formatVerifyReport(result), "PASS\njobs 2\n");
  } finally {
    await fake.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("jobs verify names a missing or changed job", async () => {
  const fake = await startFakeUpstash();
  const client = createClient({ url: ":memory:" });
  const dir = await mkdtemp(join(tmpdir(), "jobs-verify-"));
  try {
    const [first, second] = await seedUpstash(fake);
    const out = join(dir, "snapshot.json");
    await exportJobs({ url: fake.url, token: fake.token, prefixEnv: {}, out });
    const snapshot = JSON.parse(await readFile(out, "utf8"));
    await migrateLibsql({ client, url: ":memory:", test: true });
    await applyJobsRows(client, transformJobsSnapshot(snapshot));
    assert.equal((await verifyJobs(snapshot, client)).ok, true);
    await client.execute({ sql: "UPDATE jobs_docs SET body = json_set(body, '$.stage', 'offer') WHERE web_id = ?", args: [second] });
    await client.execute({ sql: "DELETE FROM jobs_docs WHERE web_id = ?", args: [first] });
    const broken = await verifyJobs(snapshot, client);
    assert.equal(broken.ok, false);
    assert.deepEqual(broken.ids, [first, second].sort());
    assert.match(formatVerifyReport(broken), /^FAIL\njobs 2\nids /);
  } finally {
    client.close();
    await fake.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("jobs export of an empty list writes an empty snapshot", async () => {
  const fake = await startFakeUpstash();
  const dir = await mkdtemp(join(tmpdir(), "jobs-empty-"));
  try {
    const out = join(dir, "snapshot.json");
    assert.equal((await exportJobs({ url: fake.url, token: fake.token, prefixEnv: {}, out })).jobs, 0);
    assert.deepEqual(transformJobsSnapshot(JSON.parse(await readFile(out, "utf8"))).jobs, []);
  } finally {
    await fake.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("jobs scripts refuse without Joe's OK, bad snapshots and local targets without --test", async () => {
  await assert.rejects(() => runExport(["--out", "/tmp/never.json"], {}, quiet), /Joe's OK/);
  await assert.rejects(() => runExport(["--i-have-joes-ok", "--out", "/tmp/never.json"], {}, quiet), /credentials are missing/);
  await assert.rejects(() => runImport(["--in", "/tmp/never.json"], {}, quiet), /Joe's OK/);
  await assert.rejects(() => runImport(["--i-have-joes-ok", "--url", ":memory:", "--in", "/tmp/never.json"], {}, quiet), /remote/);
  await assert.rejects(() => runImport(["--i-have-joes-ok", "--url", "libsql://example.turso.io", "--in", "/tmp/never.json"], {}, quiet), /auth token/);
  await assert.rejects(() => runVerify(["--snapshot", "/tmp/never.json", "--url", ":memory:"], {}, quiet), /--test/);
  assert.throws(() => transformJobsSnapshot({ kind: "joehub-journal-snapshot", entries: [] }), /not a jobs export/);
  const base = { kind: "joehub-jobs-snapshot", version: 1, prefix: "", jobs: [] };
  assert.throws(() => transformJobsSnapshot({ ...base, jobs: [{ id: "job-1" }] }), /incomplete/);
  assert.throws(() => transformJobsSnapshot({ ...base, jobs: [{ id: "job-1", createdAt: 1.5 }] }), /incomplete/);
  assert.throws(() => transformJobsSnapshot({ ...base, jobs: [{ id: "job-1", createdAt: 1 }, { id: "job-1", createdAt: 2 }] }), /duplicate/);
});
