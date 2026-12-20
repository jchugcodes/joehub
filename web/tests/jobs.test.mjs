import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@libsql/client";
import { handleJobDelete, handleJobPatch, handleJobsGet, handleJobsPost } from "../lib/api.mjs";
import { createJob, deleteJob, installMemoryJobs, JOB_ARRANGEMENTS, JOB_FITS, JOB_OUTCOMES, JOB_STAGES, patchJob } from "../lib/jobs.mjs";
import { createLimiter } from "../lib/ratelimit.mjs";
import { seal } from "../lib/sessions.mjs";
import { createRuntime } from "../lib/store.mjs";
import { createUpstashStore } from "../lib/store-upstash.mjs";
import { migrateLibsql } from "../scripts/libsql-migrate.mjs";
import { startFakeUpstash } from "./support/fakes.mjs";

// JC and JD. Fictional companies only. Fixtures only, so none of this touches real data.
const NOW = Date.parse("2026-11-20T12:00:00-05:00");
const SECRET = "jobs-route-secret";
const IP = "203.0.113.77";

const ROLE = { company: "  Northwind Traders (example)  ", title: "Operations Analyst", location: "Remote", link: "https://example.com/jobs/1", notes: "Ask about the team." };

test("stages and outcomes are the fixed lists", () => {
  assert.deepEqual(JOB_STAGES, ["saved", "applied", "interviewing", "offer"]);
  assert.deepEqual(JOB_OUTCOMES, ["accepted", "declined", "rejected", "withdrawn"]);
});

test("create trims, defaults to saved and open, and refuses a bad job with the field named", () => {
  const made = createJob([], ROLE, NOW);
  assert.equal(made.status, 201);
  assert.match(made.body.id, /^job-/);
  assert.deepEqual(
    [made.body.company, made.body.title, made.body.stage, made.body.outcome, made.body.createdAt, made.body.updatedAt],
    ["Northwind Traders (example)", "Operations Analyst", "saved", null, NOW, NOW],
  );
  const refuse = (body, field) => {
    const result = createJob([], body, NOW);
    assert.deepEqual([result.status, result.body.field, result.jobs.length], [400, field, 0], JSON.stringify(body));
  };
  refuse({}, "company");
  refuse(null, "company");
  refuse({ company: "Acme (example)" }, "title");
  refuse({ company: "x".repeat(81), title: "T" }, "company");
  refuse({ company: "A", title: "T", link: "javascript:alert(1)" }, "link");
  refuse({ company: "A", title: "T", link: "not a link" }, "link");
  refuse({ company: "A", title: "T", stage: "hired" }, "stage");
  refuse({ company: "A", title: "T", outcome: "won" }, "outcome");
  refuse({ company: "A", title: "T", notes: "n".repeat(2001) }, "notes");
});

test("patch changes the stage and outcome, keeps the rest, and a bad edit leaves the job as it was", () => {
  const made = createJob([], ROLE, NOW);
  const staged = patchJob(made.jobs, made.body.id, { stage: "interviewing" }, NOW + 1);
  assert.equal(staged.status, 200);
  assert.deepEqual([staged.body.stage, staged.body.company, staged.body.notes, staged.body.updatedAt, staged.body.createdAt], ["interviewing", "Northwind Traders (example)", "Ask about the team.", NOW + 1, NOW]);
  const ended = patchJob(staged.jobs, made.body.id, { outcome: "rejected" }, NOW + 2);
  assert.deepEqual([ended.body.stage, ended.body.outcome], ["interviewing", "rejected"]);
  const reopened = patchJob(ended.jobs, made.body.id, { outcome: null }, NOW + 3);
  assert.equal(reopened.body.outcome, null);
  const bad = patchJob(reopened.jobs, made.body.id, { stage: "nope", company: "Changed" }, NOW + 4);
  assert.deepEqual([bad.status, bad.body.field], [400, "stage"]);
  assert.equal(bad.jobs, reopened.jobs, "the list is untouched");
  assert.equal(patchJob(reopened.jobs, "job-missing", { stage: "offer" }, NOW).status, 404);
  assert.equal(patchJob(reopened.jobs, "../x", { stage: "offer" }, NOW).status, 404);
});

test("delete removes one job and answers 404 for one that is gone", () => {
  const first = createJob([], ROLE, NOW, "a");
  const second = createJob(first.jobs, { company: "Globex (example)", title: "Planner" }, NOW + 1, "b");
  const gone = deleteJob(second.jobs, first.body.id);
  assert.deepEqual([gone.status, gone.jobs.map((job) => job.company)], [200, ["Globex (example)"]]);
  assert.equal(deleteJob(gone.jobs, first.body.id).status, 404);
});

// JE: the detail fields are optional, strictly checked, and travel with the job on every store.
const DETAIL = {
  description: "Own the weekly planning review.\nWork with the regional leads.",
  pay: "$90k to $110k (example)",
  arrangement: "hybrid",
  fit: "good",
  questions: "Who does the role report to?",
  blockers: ["  Needs a work visa  ", "", "Start date is in March"],
};

test("detail fields default to not added and the enums are fixed lists", () => {
  assert.deepEqual(JOB_ARRANGEMENTS, ["remote", "hybrid", "onsite"]);
  assert.deepEqual(JOB_FITS, ["strong", "good", "weak"]);
  const made = createJob([], ROLE, NOW);
  assert.deepEqual(
    [made.body.description, made.body.pay, made.body.arrangement, made.body.fit, made.body.questions, made.body.blockers],
    ["", "", "", "", "", []],
  );
});

test("detail fields are trimmed, kept on edit, and cleared when sent empty", () => {
  const made = createJob([], { ...ROLE, ...DETAIL }, NOW);
  assert.equal(made.status, 201);
  assert.deepEqual(made.body.blockers, ["Needs a work visa", "Start date is in March"]);
  assert.deepEqual([made.body.arrangement, made.body.fit, made.body.pay], ["hybrid", "good", "$90k to $110k (example)"]);
  const renamed = patchJob(made.jobs, made.body.id, { title: "Lead Analyst" }, NOW + 1);
  assert.deepEqual([renamed.body.description, renamed.body.fit, renamed.body.blockers], [DETAIL.description, "good", made.body.blockers], "an edit that skips them keeps them");
  const cleared = patchJob(renamed.jobs, made.body.id, { arrangement: "", fit: null, blockers: [], description: "", pay: "" }, NOW + 2);
  assert.deepEqual([cleared.status, cleared.body.arrangement, cleared.body.fit, cleared.body.blockers, cleared.body.description, cleared.body.pay], [200, "", "", [], "", ""]);
  // A job saved before JE has none of these keys; an edit fills the defaults without losing anything.
  const old = [{ id: "job-old-1", company: "Acme (example)", title: "Planner", location: "", link: "", notes: "n", stage: "saved", outcome: null, createdAt: 1, updatedAt: 1 }];
  const touched = patchJob(old, "job-old-1", { fit: "weak" }, NOW);
  assert.deepEqual([touched.body.fit, touched.body.blockers, touched.body.notes], ["weak", [], "n"]);
});

test("detail fields refuse bad values with the field named", () => {
  const base = { company: "A", title: "T" };
  const refuse = (extra, field) => {
    const result = createJob([], { ...base, ...extra }, NOW);
    assert.deepEqual([result.status, result.body.field, result.jobs.length], [400, field, 0], JSON.stringify(extra).slice(0, 80));
  };
  for (const link of ["javascript:alert(1)", "data:text/html,hi", "ftp://example.com/a", "file:///etc/passwd", "//example.com", "https://" + "a".repeat(500)]) refuse({ link }, "link");
  refuse({ description: "d".repeat(4001) }, "description");
  refuse({ pay: "p".repeat(81) }, "pay");
  refuse({ location: "l".repeat(81) }, "location");
  refuse({ notes: "n".repeat(2001) }, "notes");
  refuse({ questions: "q".repeat(2001) }, "questions");
  refuse({ arrangement: "office" }, "arrangement");
  refuse({ arrangement: "Remote" }, "arrangement");
  refuse({ arrangement: 3 }, "arrangement");
  refuse({ fit: "great" }, "fit");
  refuse({ fit: ["strong"] }, "fit");
  refuse({ blockers: "visa" }, "blockers");
  refuse({ blockers: [1] }, "blockers");
  refuse({ blockers: [null] }, "blockers");
  refuse({ blockers: ["b".repeat(121)] }, "blockers");
  refuse({ blockers: Array.from({ length: 11 }, (_, i) => `b${i}`) }, "blockers");
  // The edges are fine.
  const edge = createJob([], { ...base, description: "d".repeat(4000), pay: "p".repeat(80), questions: "q".repeat(2000), blockers: Array.from({ length: 10 }, () => "b".repeat(120)), link: "http://example.com/a" }, NOW);
  assert.equal(edge.status, 201);
  // A refused edit leaves the list as it was.
  const made = createJob([], { ...base, ...DETAIL }, NOW);
  const bad = patchJob(made.jobs, made.body.id, { link: "javascript:alert(1)", fit: "strong" }, NOW + 1);
  assert.deepEqual([bad.status, bad.body.field], [400, "link"]);
  assert.equal(bad.jobs, made.jobs);
});

async function journey(store, label) {
  assert.deepEqual((await store.listJobs()).jobs, [], `${label}: starts empty`);
  const made = await store.createJob(ROLE, NOW);
  assert.equal(made.status, 201, `${label}: ${JSON.stringify(made.body)}`);
  const other = await store.createJob({ company: "Globex (example)", title: "Planner" }, NOW + 5);
  const id = made.body.id;
  assert.deepEqual((await store.listJobs()).jobs.map((job) => job.id), [other.body.id, id], `${label}: newest first`);

  // JD: the stage and outcome change and hold on the next read.
  const staged = await store.patchJob(id, { stage: "applied" }, NOW + 10);
  assert.equal(staged.status, 200, label);
  assert.equal((await store.patchJob(id, { stage: "interviewing", outcome: "withdrawn" }, NOW + 11)).status, 200, label);
  const stored = (await store.listJobs()).jobs.find((job) => job.id === id);
  assert.deepEqual([stored.stage, stored.outcome, stored.company, stored.link, stored.updatedAt], ["interviewing", "withdrawn", "Northwind Traders (example)", "https://example.com/jobs/1", NOW + 11], label);

  // JC: an edit holds; a refused edit and a refused add change nothing.
  assert.equal((await store.patchJob(id, { title: "Senior Operations Analyst" }, NOW + 12)).status, 200, label);
  const refused = await store.patchJob(id, { title: "", stage: "offer" }, NOW + 13);
  assert.deepEqual([refused.status, refused.body.field], [400, "title"], label);
  assert.equal((await store.createJob({ company: "", title: "x" }, NOW)).status, 400, label);
  assert.equal((await store.patchJob("job-missing", { stage: "offer" }, NOW)).status, 404, label);
  const after = (await store.listJobs()).jobs;
  assert.equal(after.length, 2, label);
  assert.deepEqual(after.find((job) => job.id === id).title, "Senior Operations Analyst", label);
  assert.equal(after.find((job) => job.id === id).stage, "interviewing", label);

  // JE: the detail fields hold on this store, a refused one changes nothing, and clearing a blocker holds.
  const detailed = await store.patchJob(id, DETAIL, NOW + 14);
  assert.equal(detailed.status, 200, `${label}: ${JSON.stringify(detailed.body)}`);
  const back = (await store.listJobs()).jobs.find((job) => job.id === id);
  assert.deepEqual([back.description, back.pay, back.arrangement, back.fit, back.questions, back.blockers], [DETAIL.description, DETAIL.pay, "hybrid", "good", DETAIL.questions, ["Needs a work visa", "Start date is in March"]], label);
  assert.equal((await store.patchJob(id, { link: "javascript:alert(1)" }, NOW + 15)).status, 400, label);
  assert.equal((await store.patchJob(id, { blockers: ["Start date is in March"] }, NOW + 16)).status, 200, label);
  assert.deepEqual((await store.listJobs()).jobs.find((job) => job.id === id).blockers, ["Start date is in March"], label);
  assert.equal((await store.listJobs()).jobs.find((job) => job.id === id).link, "https://example.com/jobs/1", `${label}: a refused edit changed nothing`);

  // TD: the interview date holds on this store, a bad one is refused and changes nothing, an empty one clears it.
  assert.equal((await store.patchJob(id, { interviewAt: "2026-12-04T10:30" }, NOW + 17)).status, 200, label);
  assert.equal((await store.listJobs()).jobs.find((job) => job.id === id).interviewAt, "2026-12-04T10:30", label);
  assert.equal((await store.patchJob(id, { title: "Analyst" }, NOW + 18)).status, 200, label);
  assert.equal((await store.listJobs()).jobs.find((job) => job.id === id).interviewAt, "2026-12-04T10:30", `${label}: an edit without it keeps it`);
  const badDate = await store.patchJob(id, { interviewAt: "2026-02-30" }, NOW + 19);
  assert.deepEqual([badDate.status, badDate.body.field], [400, "interviewAt"], label);
  assert.equal((await store.listJobs()).jobs.find((job) => job.id === id).interviewAt, "2026-12-04T10:30", label);
  assert.equal((await store.patchJob(id, { interviewAt: "" }, NOW + 20)).status, 200, label);
  assert.equal("interviewAt" in (await store.listJobs()).jobs.find((job) => job.id === id), false, `${label}: cleared`);

  // Delete is permanent and only removes that job.
  assert.deepEqual((await store.deleteJob(id)).body, { deleted: true, id }, label);
  assert.deepEqual((await store.listJobs()).jobs.map((job) => job.id), [other.body.id], label);
  assert.equal((await store.deleteJob(id)).status, 404, label);
}

test("memory store: jobs round-trip", async () => {
  await journey(installMemoryJobs({}), "memory");
});

test("upstash store: jobs round-trip, persist across store instances, and use one key", async () => {
  const fake = await startFakeUpstash();
  try {
    const env = { VERCEL_ENV: "preview" };
    const store = createUpstashStore({ url: fake.url, token: fake.token, env });
    await journey(store, "upstash");
    const made = await store.createJob(ROLE, NOW + 100);
    const reopened = createUpstashStore({ url: fake.url, token: fake.token, env });
    assert.equal((await reopened.listJobs()).jobs[0].id, made.body.id);
    const writes = fake.commands.filter((args) => args[0] === "SET" && String(args[1]).includes("jobs"));
    assert.ok(writes.length > 0);
    assert.ok(writes.every((args) => String(args[1]).endsWith("joehub:jobs:list")), "one key");
  } finally {
    await fake.stop();
  }
});

test("libsql store: jobs round-trip from the 009 migration, one row each, behind JOEHUB_BACKEND_JOBS", async () => {
  const fake = await startFakeUpstash();
  const client = createClient({ url: ":memory:" });
  try {
    await migrateLibsql({ client, url: ":memory:", test: true });
    const env = { NODE_ENV: "production", UPSTASH_REDIS_REST_URL: fake.url, UPSTASH_REDIS_REST_TOKEN: fake.token, JOEHUB_LIBSQL_URL: "libsql://example.turso.io" };
    // Without the flag, jobs stay on Upstash and libSQL is never opened.
    const flagOff = createRuntime(env, { sqliteClient: client }).store;
    assert.equal((await flagOff.createJob(ROLE, NOW)).status, 201);
    assert.equal(Number((await client.execute("SELECT COUNT(*) AS n FROM jobs_docs")).rows[0].n), 0);
    const sqlite = createRuntime({ ...env, JOEHUB_BACKEND_JOBS: "sqlite" }, { sqliteClient: client }).store;
    assert.deepEqual((await sqlite.listJobs()).jobs, [], "the sqlite area starts empty");
    await journey(sqlite, "libsql");
    // The journey leaves one job behind; add another and read the rows back.
    const made = await sqlite.createJob(ROLE, NOW + 100);
    const row = await client.execute({ sql: "SELECT web_id, body, created_at FROM jobs_docs WHERE web_id = ?", args: [made.body.id] });
    assert.equal(row.rows.length, 1);
    assert.equal(Number(row.rows[0].created_at), NOW + 100);
    assert.deepEqual(JSON.parse(String(row.rows[0].body)), made.body);
    assert.equal(Number((await client.execute("SELECT COUNT(*) AS n FROM jobs_docs")).rows[0].n), 2, "one row per job");
    // A second store on the same database sees it.
    const again = createRuntime({ ...env, JOEHUB_BACKEND_JOBS: "sqlite" }, { sqliteClient: client }).store;
    assert.equal((await again.listJobs()).jobs[0].id, made.body.id);
    // The box applications table is not used.
    assert.equal(Number((await client.execute("SELECT COUNT(*) AS n FROM applications")).rows[0].n), 0);
  } finally {
    client.close();
    await fake.stop();
  }
});

function headersFor(cookie) {
  return { get: (name) => (String(name || "").toLowerCase() === "cookie" && cookie ? `joehub_session=${cookie}` : "") };
}

async function openRoutes() {
  const env = { NODE_ENV: "development", JOEHUB_SESSION_SECRET: SECRET };
  const runtime = createRuntime(env);
  const session = { id: "session-jobs", deviceId: "device-jobs", createdAt: NOW, expiresAt: NOW + 14 * 24 * 60 * 60 * 1000, revoked: false, owner: "owner-subject", label: "browser" };
  await runtime.store.putSession(session, NOW);
  return { env, store: runtime.store, cookie: seal(SECRET, session.id), limiter: createLimiter(200) };
}

test("jobs routes need a session, answer 400 and 404 plainly, and work in production", async () => {
  const { env, store, cookie, limiter } = await openRoutes();
  const headers = headersFor(cookie);
  assert.equal((await handleJobsGet(headersFor(""), env, store, limiter, NOW, IP)).status, 401);
  assert.equal((await handleJobsPost(ROLE, headersFor(""), env, store, limiter, NOW, IP)).status, 401);
  assert.deepEqual((await handleJobsGet(headers, env, store, limiter, NOW, IP)).body.jobs, []);

  const bad = await handleJobsPost({ company: "Acme (example)" }, headers, env, store, limiter, NOW, IP);
  assert.deepEqual([bad.status, bad.body.field], [400, "title"]);
  assert.equal((await handleJobsPost(null, headers, env, store, limiter, NOW, IP)).status, 400);

  const made = await handleJobsPost(ROLE, headers, env, store, limiter, NOW, IP);
  assert.equal(made.status, 201);
  const id = made.body.id;
  const patched = await handleJobPatch(id, { stage: "offer", outcome: "accepted" }, headers, env, store, limiter, NOW + 1, IP);
  assert.deepEqual([patched.status, patched.body.stage, patched.body.outcome], [200, "offer", "accepted"]);
  assert.equal((await handleJobPatch("job-nope", { stage: "offer" }, headers, env, store, limiter, NOW, IP)).status, 404);
  assert.equal((await handleJobPatch(id, { stage: "bogus" }, headers, env, store, limiter, NOW, IP)).status, 400);
  assert.equal((await handleJobsGet(headers, env, store, limiter, NOW, IP)).body.jobs[0].stage, "offer");
  assert.equal((await handleJobDelete("job-nope", headers, env, store, limiter, NOW, IP)).status, 404);
  assert.equal((await handleJobDelete(id, headers, env, store, limiter, NOW, IP)).status, 200);
  assert.deepEqual((await handleJobsGet(headers, env, store, limiter, NOW, IP)).body.jobs, []);

  // A store that cannot answer is a 503, never a thrown error or a half write.
  const broken = { ...store, createJob: async () => { throw new Error("down"); } };
  assert.equal((await handleJobsPost(ROLE, headers, env, broken, limiter, NOW, IP)).status, 503);

  // Production serves the area with a session and refuses it without one.
  const production = { ...env, VERCEL_ENV: "production" };
  assert.equal((await handleJobsGet(headersFor(""), production, store, limiter, NOW, IP)).status, 401);
  assert.equal((await handleJobsPost(ROLE, headersFor(""), production, store, limiter, NOW, IP)).status, 401);
  assert.equal((await handleJobsGet(headers, production, store, limiter, NOW, IP)).status, 200);
  assert.deepEqual((await handleJobsGet(headers, production, store, limiter, NOW, IP)).body.jobs, []);
  const prodMade = await handleJobsPost(ROLE, headers, production, store, limiter, NOW, IP);
  assert.equal(prodMade.status, 201);
  assert.equal((await handleJobPatch(prodMade.body.id, { stage: "offer" }, headers, production, store, limiter, NOW + 1, IP)).status, 200);
  assert.equal((await handleJobDelete(prodMade.body.id, headers, production, store, limiter, NOW, IP)).status, 200);
  assert.deepEqual((await store.listJobs()).jobs, []);
});
