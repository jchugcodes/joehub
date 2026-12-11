import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createClient } from "@libsql/client";
import { createUpstashStore } from "../lib/store-upstash.mjs";
import { migrateLibsql } from "../scripts/libsql-migrate.mjs";
import { exportJobs, runExport } from "../scripts/jobs-export.mjs";
import { applyJobsRows, runImport } from "../scripts/jobs-import.mjs";
import { runTransform, transformJobsSnapshot } from "../scripts/jobs-transform.mjs";
import { runVerify, verifyJobs } from "../scripts/jobs-verify.mjs";
import { startFakeUpstash } from "./support/fakes.mjs";

// JC/JD cutover scripts. Fictional companies and notes only. Nothing here touches real data.
const NOW = Date.parse("2026-12-01T15:00:00.000Z");
const WRITES = new Set(["SET", "DEL", "ZADD", "ZREM", "INCR", "EXPIRE", "GETDEL", "SADD", "MSET", "UNLINK", "HSET"]);

function scratch() {
  const dir = mkdtempSync(path.join(tmpdir(), "jobs-migrate-"));
  return { dir, file: path.join(dir, "joehub.db"), remove: () => rmSync(dir, { recursive: true, force: true }) };
}

/** A few synthetic jobs: one with history, one finished, one found by a role-finder with a blocker. */
async function seed(store) {
  const first = await store.createJob({ company: "Example Widgets Co", title: "Support Engineer", link: "https://jobs.example.test/widgets/1", stage: "applied" }, NOW);
  await store.patchJob(first.body.id, { op: "addEvent", kind: "manual", date: "2026-12-01", text: "Phone screen (example)" }, NOW + 1000);
  await store.patchJob(first.body.id, { stage: "interviewing" }, NOW + 2000);
  const second = await store.createJob({ company: "Sample Freight Ltd", title: "Dispatcher", blockers: ["Needs a license (example)"] }, NOW + 5000);
  await store.patchJob(second.body.id, { outcome: "rejected" }, NOW + 6000);
  await store.ingestRoles(
    [{ company: "Placeholder Labs", title: "Analyst", location: "", link: "https://jobs.example.test/labs/9", notes: "", description: "", pay: "", arrangement: "", fit: "", questions: "", blockers: [], stage: "saved", outcome: null }],
    { role: "role-finder", name: "Example Scout" },
    NOW + 9000,
  );
}

test("export refuses without Joe's OK and never writes to Upstash", async () => {
  const fake = await startFakeUpstash();
  const box = scratch();
  const out = path.join(box.dir, "snapshot.json");
  const env = { UPSTASH_REDIS_REST_URL: fake.url, UPSTASH_REDIS_REST_TOKEN: fake.token };
  try {
    await seed(createUpstashStore({ url: fake.url, token: fake.token, env: { VERCEL_ENV: "preview" } }));
    await assert.rejects(() => runExport(["--out", out], env), /Joe's OK/);
    await assert.rejects(() => runExport(["--i-have-joes-ok"], env), /snapshot path/);
    await assert.rejects(() => runExport(["--i-have-joes-ok", "--out", out, "--wat"], env), /unknown argument/);
    await assert.rejects(() => runExport(["--i-have-joes-ok", "--out", out], {}), /credentials/);
    await assert.rejects(() => runExport(["--i-have-joes-ok", "--out", out], { ...env, JOEHUB_KEY_PREFIX: "BAD" }), /prefix/);
    const mark = fake.commands.length;
    let printed = "";
    const result = await runExport(["--i-have-joes-ok", "--out", out], env, { stdout: (text) => (printed += text) });
    const used = fake.commands.slice(mark);
    assert.deepEqual(used.map((command) => [command[0], command[1]]), [["GET", "joehub:jobs:list"]]);
    assert.equal(used.some((command) => WRITES.has(command[0])), false);
    assert.equal(result.jobs, 3);
    assert.match(printed, /jobs 3/);
    assert.match(printed, new RegExp(`sha256 ${result.sha256}`));
    assert.equal(printed.includes("Widgets"), false, "no job text is printed");
    assert.equal(statSync(out).mode & 0o777, 0o600);
  } finally {
    await fake.stop();
    box.remove();
  }
});

test("export honors JOEHUB_KEY_PREFIX and fails closed on a malformed list", async () => {
  const fake = await startFakeUpstash();
  const box = scratch();
  const out = path.join(box.dir, "snapshot.json");
  const send = (args) => fetch(fake.url, { method: "POST", headers: { authorization: `Bearer ${fake.token}`, "content-type": "application/json" }, body: JSON.stringify(args) });
  try {
    await send(["SET", "joehub-preview:jobs:list", JSON.stringify([{ id: "job-1-a", company: "Example Widgets Co", title: "Tester" }])]);
    const mark = fake.commands.length;
    const result = await exportJobs({ url: fake.url, token: fake.token, prefixEnv: { JOEHUB_KEY_PREFIX: "joehub-preview:" }, out });
    assert.equal(result.jobs, 1);
    assert.deepEqual(fake.commands.slice(mark)[0], ["GET", "joehub-preview:jobs:list"]);
    // An empty key exports an empty snapshot.
    assert.equal((await exportJobs({ url: fake.url, token: fake.token, prefixEnv: {}, out })).jobs, 0);
    for (const bad of ["not json", JSON.stringify({ a: 1 }), JSON.stringify([null]), JSON.stringify([{ company: "No id" }]), JSON.stringify([[]])]) {
      await send(["SET", "joehub:jobs:list", bad]);
      await assert.rejects(() => exportJobs({ url: fake.url, token: fake.token, prefixEnv: {}, out }), /refusing to export/, bad);
    }
    fake.setFail(true);
    await assert.rejects(() => exportJobs({ url: fake.url, token: fake.token, prefixEnv: {}, out }), /read failed/);
  } finally {
    await fake.stop();
    box.remove();
  }
});

test("transform refuses incomplete, duplicate and foreign snapshots", () => {
  const good = { id: "job-1-a", company: "Example Widgets Co", title: "Tester", stage: "saved", outcome: null, createdAt: NOW, events: [] };
  const wrap = (...jobs) => ({ kind: "joehub-jobs-snapshot", version: 1, jobs });
  assert.equal(transformJobsSnapshot(wrap(good)).jobs.length, 1);
  assert.throws(() => transformJobsSnapshot({ kind: "other", jobs: [] }), /not a jobs export/);
  assert.throws(() => transformJobsSnapshot(null), /not a jobs export/);
  for (const bad of [{ ...good, id: "x" }, { ...good, company: "" }, { ...good, title: 5 }, { ...good, stage: "nope" }, { ...good, outcome: "nope" }, { ...good, createdAt: "soon" }, { ...good, createdAt: 1.5 }, { ...good, events: {} }, null]) {
    assert.throws(() => transformJobsSnapshot(wrap(bad)), /incomplete/, JSON.stringify(bad));
  }
  assert.throws(() => transformJobsSnapshot(wrap(good, good)), /duplicate/);
});

test("round trip: export, transform, import and verify agree, and a missing OK or remote-less URL is refused", async () => {
  const fake = await startFakeUpstash();
  const box = scratch();
  const snapshot = path.join(box.dir, "snapshot.json");
  const rowsPath = path.join(box.dir, "rows.json");
  const database = `file:${box.file}`;
  const previousExit = process.exitCode;
  try {
    await seed(createUpstashStore({ url: fake.url, token: fake.token, env: { VERCEL_ENV: "preview" } }));
    await runExport(["--i-have-joes-ok", "--out", snapshot], { UPSTASH_REDIS_REST_URL: fake.url, UPSTASH_REDIS_REST_TOKEN: fake.token }, { stdout: () => {} });
    let transformed = "";
    await assert.rejects(() => runTransform(["--in", snapshot], { stdout: () => {} }), /required/);
    await runTransform(["--in", snapshot, "--out", rowsPath], { stdout: (text) => (transformed += text) });
    assert.match(transformed, /jobs 3/);
    assert.equal(transformed.includes("Widgets"), false);
    assert.equal(statSync(rowsPath).mode & 0o777, 0o600);

    const env = {};
    const client = createClient({ url: database });
    await migrateLibsql({ client, url: database, test: true });
    client.close();

    await assert.rejects(() => runImport(["--in", rowsPath, "--url", database, "--test"], env, { stdout: () => {} }), /Joe's OK/);
    await assert.rejects(() => runImport(["--i-have-joes-ok", "--in", rowsPath, "--url", database], env, { stdout: () => {} }), /remote/);
    await assert.rejects(() => runImport(["--i-have-joes-ok", "--url", database, "--test"], env, { stdout: () => {} }), /rows path/);
    let imported = "";
    await runImport(["--i-have-joes-ok", "--in", rowsPath, "--url", database, "--test"], env, { stdout: (text) => (imported += text) });
    assert.match(imported, /jobs 3/);

    // A second import into the now non-empty target is refused unless --merge, which upserts.
    await assert.rejects(() => runImport(["--i-have-joes-ok", "--in", rowsPath, "--url", database, "--test"], env, { stdout: () => {} }), /already has jobs/);
    await runImport(["--i-have-joes-ok", "--merge", `--in=${rowsPath}`, `--url=${database}`, "--test"], env, { stdout: () => {} });

    await assert.rejects(() => runVerify(["--snapshot", snapshot, "--url", database], env, { stdout: () => {} }), /need --test/);
    let report = "";
    process.exitCode = undefined;
    const result = await runVerify(["--snapshot", snapshot, "--url", database, "--test"], env, { stdout: (text) => (report += text) });
    assert.equal(result.ok, true);
    assert.equal(process.exitCode, undefined);
    assert.equal(report, "PASS\njobs 3\n");
    assert.equal(report.includes("Widgets"), false);
  } finally {
    process.exitCode = previousExit;
    await fake.stop();
    box.remove();
  }
});

test("import runs one transaction and rolls back on a bad row; merge upserts", async () => {
  const client = createClient({ url: ":memory:" });
  try {
    await migrateLibsql({ client, url: ":memory:", test: true });
    const job = (id, company) => ({ id, company, title: "Tester", stage: "saved", outcome: null, createdAt: NOW, events: [] });
    const rows = transformJobsSnapshot({ kind: "joehub-jobs-snapshot", jobs: [job("job-1-a", "Example Widgets Co"), job("job-2-b", "Sample Freight Ltd")] });
    await assert.rejects(() => applyJobsRows(client, { kind: "other", jobs: [] }), /not a jobs transform/);
    await assert.rejects(() => applyJobsRows(client, { ...rows, jobs: [...rows.jobs, { web_id: "job-3-c", body: 5, created_at: NOW }] }), /incomplete/);
    // A row the table's CHECK rejects aborts the whole write.
    await assert.rejects(() => applyJobsRows(client, { ...rows, jobs: [...rows.jobs, { web_id: "", body: "{}", created_at: NOW }] }));
    assert.equal(Number((await client.execute("SELECT count(*) AS n FROM jobs_docs")).rows[0].n), 0, "nothing was written");
    assert.deepEqual(await applyJobsRows(client, rows), { jobs: 2 });
    await assert.rejects(() => applyJobsRows(client, rows), /already has jobs/);
    const changed = transformJobsSnapshot({ kind: "joehub-jobs-snapshot", jobs: [job("job-1-a", "Renamed Co (example)")] });
    await applyJobsRows(client, changed, { merge: true });
    const all = (await client.execute("SELECT web_id, body FROM jobs_docs ORDER BY web_id")).rows;
    assert.equal(all.length, 2);
    assert.equal(JSON.parse(String(all[0].body)).company, "Renamed Co (example)");
  } finally {
    client.close();
  }
});

test("verify catches a missing job, a changed history and a stray job", async () => {
  const fake = await startFakeUpstash();
  const box = scratch();
  const snapshotPath = path.join(box.dir, "snapshot.json");
  const client = createClient({ url: ":memory:" });
  try {
    await seed(createUpstashStore({ url: fake.url, token: fake.token, env: { VERCEL_ENV: "preview" } }));
    await exportJobs({ url: fake.url, token: fake.token, prefixEnv: {}, out: snapshotPath });
    const snapshot = JSON.parse(await readFile(snapshotPath, "utf8"));
    await migrateLibsql({ client, url: ":memory:", test: true });
    await applyJobsRows(client, transformJobsSnapshot(snapshot));
    assert.deepEqual(await verifyJobs(snapshot, client), { ok: true, jobs: 3, ids: [], views: [] });

    const withEvents = snapshot.jobs.find((job) => job.events.length > 1);
    const row = (await client.execute({ sql: "SELECT body FROM jobs_docs WHERE web_id = ?", args: [withEvents.id] })).rows[0];
    const doc = JSON.parse(String(row.body));
    await client.execute({ sql: "UPDATE jobs_docs SET body = ? WHERE web_id = ?", args: [JSON.stringify({ ...doc, events: doc.events.slice(1) }), withEvents.id] });
    const changed = await verifyJobs(snapshot, client);
    assert.equal(changed.ok, false);
    assert.deepEqual(changed.ids, [withEvents.id]);
    assert.ok(changed.views.includes("history"));

    await client.execute({ sql: "UPDATE jobs_docs SET body = ? WHERE web_id = ?", args: [JSON.stringify(doc), withEvents.id] });
    await client.execute({ sql: "DELETE FROM jobs_docs WHERE web_id = ?", args: [snapshot.jobs[0].id] });
    const missing = await verifyJobs(snapshot, client);
    assert.equal(missing.ok, false);
    assert.ok(missing.ids.includes(snapshot.jobs[0].id));

    await applyJobsRows(client, transformJobsSnapshot(snapshot), { merge: true });
    await client.execute({ sql: "INSERT INTO jobs_docs (web_id, body, created_at) VALUES (?, ?, ?)", args: ["job-9-z", JSON.stringify({ id: "job-9-z", company: "Stray Co (example)", title: "X", stage: "saved", createdAt: NOW }), NOW] });
    const stray = await verifyJobs(snapshot, client);
    assert.equal(stray.ok, false);
    assert.ok(stray.ids.includes("job-9-z"));

    // The command sets a non-zero exit code on a mismatch.
    const database = `file:${box.file}`;
    const file = createClient({ url: database });
    await migrateLibsql({ client: file, url: database, test: true });
    file.close();
    const previousExit = process.exitCode;
    let report = "";
    const result = await runVerify(["--snapshot", snapshotPath, "--url", database, "--test"], {}, { stdout: (text) => (report += text) });
    assert.equal(result.ok, false);
    assert.equal(process.exitCode, 1);
    assert.match(report, /^FAIL\njobs 3\nids /);
    process.exitCode = previousExit;
    for (const bad of [{ kind: "joehub-jobs-snapshot", version: 1 }, { kind: "joehub-jobs-snapshot", jobs: {} }]) {
      await writeFile(snapshotPath, JSON.stringify(bad));
      await assert.rejects(() => runVerify([`--snapshot=${snapshotPath}`, `--url=${database}`, "--test"], {}, { stdout: () => {} }), /not a jobs export/);
    }
    await writeFile(snapshotPath, "{}");
    await assert.rejects(() => runVerify(["--snapshot", snapshotPath, "--url", database, "--test"], {}, { stdout: () => {} }), /not a jobs export/);
  } finally {
    client.close();
    await fake.stop();
    box.remove();
  }
});
