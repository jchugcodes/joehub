import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@libsql/client";
import { handleIngest } from "../lib/ingest.mjs";
import { addFoundRoles, createJob, inboxBucket, installMemoryJobs, listingKey, parseFoundRoles, patchJob, pipelineJobs } from "../lib/jobs.mjs";
import { createRuntime } from "../lib/store.mjs";
import { createUpstashStore } from "../lib/store-upstash.mjs";
import { mintIngestToken, mintRoleToken, revokeIngestToken } from "../scripts/ingest-token.mjs";
import { migrateLibsql } from "../scripts/libsql-migrate.mjs";
import { startFakeUpstash } from "./support/fakes.mjs";

// BR and JB. Fictional companies and links only. Now is Fri Nov 20, 2026, 12:00 ET.
const NOW = Date.parse("2026-11-20T12:00:00-05:00");
const PRODUCTION = { VERCEL_ENV: "production" };

const ROLE_A = { company: "Northwind Traders (example)", title: "Operations Analyst", location: "Remote", link: "https://example.com/jobs/101", pay: "$80k (example)", arrangement: "remote", fit: "good" };
const ROLE_B = { company: "Contoso Freight (example)", title: "Planner", link: "https://example.com/jobs/202" };

async function setup(store = installMemoryJobs({})) {
  const client = createClient({ url: ":memory:" });
  await migrateLibsql({ client, url: ":memory:", test: true });
  const scout = await mintRoleToken(client, "role-finder", "Scout", new Date(NOW));
  const cato = await mintIngestToken(client, "cato", new Date(NOW));
  const archer = await mintIngestToken(client, "archer", new Date(NOW));
  const post = (token, body, { entity = "roles", raw, env = PRODUCTION, key } = {}) => {
    const headers = new Headers();
    if (token) headers.set("authorization", `Bearer ${token}`);
    if (key) headers.set("idempotency-key", key);
    return handleIngest({ entity, rawBody: raw ?? JSON.stringify(body), headers, env, now: NOW, client, store });
  };
  return { client, store, scout, cato, archer, post };
}

test("a role-finder token posts found roles and the source is its display name", async () => {
  const { client, store, scout, post } = await setup();
  try {
    const saved = await post(scout, { roles: [ROLE_A, ROLE_B] });
    assert.deepEqual(saved, { status: 200, body: { added: 2, duplicates: 0 } });
    const { jobs } = await store.listJobs();
    assert.equal(jobs.length, 2);
    for (const job of jobs) {
      assert.deepEqual(job.source, { role: "role-finder", name: "Scout" });
      assert.equal(job.review, "new");
      assert.equal(job.stage, "saved");
      assert.equal(job.outcome, null);
      assert.equal(job.events[0].text, "Found by Scout");
    }
    // The pipeline views never see them; the inbox does.
    assert.deepEqual(pipelineJobs(jobs), []);
    assert.deepEqual(jobs.map((job) => inboxBucket(job, "2026-11-20")), ["new", "new"]);
  } finally {
    client.close();
  }
});

test("a repeat listing is skipped, in the same post and across posts, ignoring a trailing slash and the fragment", async () => {
  const { client, store, scout, post } = await setup();
  try {
    const first = await post(scout, { roles: [ROLE_A, { ...ROLE_A, title: "Same listing again" }] });
    assert.deepEqual(first.body, { added: 1, duplicates: 1 });
    const second = await post(scout, { roles: [{ ...ROLE_A, link: "https://EXAMPLE.com/jobs/101/#apply" }, ROLE_B] });
    assert.deepEqual(second.body, { added: 1, duplicates: 1 });
    assert.equal((await store.listJobs()).jobs.length, 2);
    // A job Joe added by hand with the same link counts as a repeat too.
    const hand = await store.createJob({ company: "Fabrikam (example)", title: "Buyer", link: "https://example.com/jobs/303" }, NOW);
    assert.equal(hand.status, 201);
    const third = await post(scout, { roles: [{ company: "Fabrikam (example)", title: "Buyer", link: "https://example.com/jobs/303" }] });
    assert.deepEqual(third.body, { added: 0, duplicates: 1 });
    assert.equal(listingKey("https://example.com/jobs/1/"), listingKey("https://example.com/jobs/1#top"));
  } finally {
    client.close();
  }
});

test("validation names the field and writes nothing", async () => {
  const { client, store, scout, post } = await setup();
  try {
    const fields = async (body, raw) => {
      const result = await post(scout, body, { raw });
      assert.equal(result.status, 400, JSON.stringify(body));
      return result.body.fields;
    };
    assert.deepEqual(await fields(null, "not json"), ["body"]);
    assert.deepEqual(await fields({}), ["roles"]);
    assert.deepEqual(await fields({ roles: [] }), ["roles"]);
    assert.deepEqual(await fields({ roles: "x" }), ["roles"]);
    assert.deepEqual(await fields({ roles: [ROLE_A], extra: 1 }), ["body"]);
    assert.deepEqual(await fields({ roles: [ROLE_A, { ...ROLE_B, company: "" }] }), ["roles[1].company"]);
    assert.deepEqual(await fields({ roles: [{ company: "A (example)", title: "B" }] }), ["roles[0].link"]);
    assert.deepEqual(await fields({ roles: [{ ...ROLE_A, link: "ftp://example.com/x" }] }), ["roles[0].link"]);
    assert.deepEqual(await fields({ roles: [{ ...ROLE_A, stage: "offer" }] }), ["roles[0].stage"]);
    assert.deepEqual(await fields({ roles: [{ ...ROLE_A, fit: "perfect" }] }), ["roles[0].fit"]);
    assert.deepEqual(await fields({ roles: Array.from({ length: 51 }, () => ROLE_A) }), ["roles"]);
    assert.equal((await store.listJobs()).jobs.length, 0, "a refused post writes nothing");
    assert.equal(parseFoundRoles({ roles: [ROLE_A] }).ok, true);
  } finally {
    client.close();
  }
});

test("only a role-finder token may post roles, and only the right role may post each entity", async () => {
  const { client, store, scout, cato, archer, post } = await setup();
  try {
    assert.equal((await post(null, { roles: [ROLE_A] })).status, 401);
    assert.equal((await post("jht_not-a-token", { roles: [ROLE_A] })).status, 401);
    assert.equal((await post(cato, { roles: [ROLE_A] })).status, 403);
    assert.equal((await post(archer, { roles: [ROLE_A] })).status, 403);
    assert.equal((await post(scout, { title: "A task" }, { entity: "tasks", key: "k1", env: { JOEHUB_BACKEND_TASKS: "sqlite", VERCEL_ENV: "production" } })).status, 403);
    assert.equal((await post(scout, {}, { entity: "investments" })).status, 403);
    // A principal made the old way (Scout as an owner) has no role, so it can not post either.
    const legacyScout = await mintIngestToken(client, "ledger", new Date(NOW));
    assert.equal((await post(legacyScout, { roles: [ROLE_A] })).status, 403);
    assert.equal((await store.listJobs()).jobs.length, 0);
  } finally {
    client.close();
  }
});

test("old Cato and Archer tokens keep working with no role stored, and a new role token does too", async () => {
  const { client, store, cato, archer, post } = await setup();
  try {
    const roleRows = await client.execute("SELECT COUNT(*) AS n FROM principal_roles");
    assert.equal(Number(roleRows.rows[0].n), 1, "only Scout has a role row");
    const task = await post(cato, { title: "Pack the sample" }, { entity: "tasks", key: "k1", env: { JOEHUB_BACKEND_TASKS: "sqlite", VERCEL_ENV: "production" } });
    assert.equal(task.status, 201);
    const savedInvestments = await post(archer, {}, { entity: "investments" });
    assert.equal(savedInvestments.status, 400, "authorised, then refused for the empty snapshot");
    assert.ok(Array.isArray(savedInvestments.body.fields));
    // A second task-writer under another name works the same way.
    const tinker = await mintRoleToken(client, "task-writer", "Tinker", new Date(NOW));
    const second = await post(tinker, { title: "Another sample" }, { entity: "tasks", key: "k2", env: { JOEHUB_BACKEND_TASKS: "sqlite", VERCEL_ENV: "production" } });
    assert.equal(second.status, 201);
    assert.equal((await post(tinker, { roles: [ROLE_A] })).status, 403);
    assert.equal((await store.listJobs()).jobs.length, 0);
  } finally {
    client.close();
  }
});

test("revoking stops a token, including a legacy one, and re-minting the legacy principal restores it", async () => {
  const { client, scout, cato, post } = await setup();
  try {
    const env = { JOEHUB_BACKEND_TASKS: "sqlite", VERCEL_ENV: "production" };
    assert.equal((await post(cato, { title: "Before" }, { entity: "tasks", key: "r1", env })).status, 201);
    await revokeIngestToken(client, "Cato", new Date(NOW));
    assert.equal((await post(cato, { title: "After" }, { entity: "tasks", key: "r2", env })).status, 401);
    const fresh = await mintIngestToken(client, "cato", new Date(NOW));
    assert.equal((await post(fresh, { title: "Again" }, { entity: "tasks", key: "r3", env })).status, 201);
    // A role token: revoked, then the same name made again for the role.
    assert.equal((await post(scout, { roles: [ROLE_A] })).status, 200);
    await revokeIngestToken(client, "Scout", new Date(NOW));
    assert.equal((await post(scout, { roles: [ROLE_B] })).status, 401);
    const next = await mintRoleToken(client, "role-finder", "Scout", new Date(NOW));
    assert.equal((await post(next, { roles: [ROLE_B] })).status, 200);
    await assert.rejects(() => revokeIngestToken(client, "Nobody", new Date(NOW)), /no token named/);
    await assert.rejects(() => mintRoleToken(client, "boss", "X"), /role must be one of/);
    await assert.rejects(() => mintRoleToken(client, "role-finder", "bad;name"), /name must be/);
  } finally {
    client.close();
  }
});

test("a switch: a new name for the same role writes under that name, the old token is revoked", async () => {
  const { client, store, scout, post } = await setup();
  try {
    assert.equal((await post(scout, { roles: [ROLE_A] })).status, 200);
    const newFinder = await mintRoleToken(client, "role-finder", "Finder 2", new Date(NOW));
    assert.equal((await post(newFinder, { roles: [ROLE_B] })).status, 200);
    await revokeIngestToken(client, "Scout", new Date(NOW));
    assert.equal((await post(scout, { roles: [ROLE_B] })).status, 401);
    const { jobs } = await store.listJobs();
    assert.deepEqual(jobs.map((job) => job.source.name).sort(), ["Finder 2", "Scout"]);
  } finally {
    client.close();
  }
});

test("review and snooze: interested, pass, save and back; snooze needs a later Detroit day and wakes by itself", () => {
  const made = addFoundRoles([], [parseFoundRoles({ roles: [ROLE_A] }).roles[0]], { role: "role-finder", name: "Scout" }, NOW);
  const job = made.added[0];
  let list = made.jobs;
  let tick = 0;
  const act = (body, at = NOW + ++tick * 1000) => {
    const result = patchJob(list, job.id, body, at);
    if (result.status === 200) list = result.jobs;
    return result;
  };
  const now = () => list.find((item) => item.id === job.id);
  for (const [status, text] of [["interested", "Marked interested"], ["pass", "Passed"], ["save", "Saved for later"], ["new", "Back to review"]]) {
    const result = act({ op: "review", status });
    assert.equal(result.status, 200);
    assert.equal(result.body.review, status);
    assert.equal(result.body.events[0].text, text);
    assert.equal(result.body.stage, "saved", "a decision never moves the pipeline stage");
    assert.equal(result.body.outcome, null);
  }
  assert.deepEqual([act({ op: "review", status: "applied" }).status, act({ op: "review" }).status], [400, 400]);
  assert.equal(act({ op: "review", status: "applied" }).body.field, "status");

  // Today in Detroit is 2026-11-20: a snooze must be after it, a real date, and within a year.
  for (const until of ["2026-11-20", "2026-11-19", "2026-02-30", "soon", "2028-01-01", 5]) {
    const result = act({ op: "snooze", until });
    assert.equal(result.status, 400, String(until));
    assert.equal(result.body.field, "until");
  }
  assert.equal(act({ op: "snooze", until: "2026-11-21" }).status, 200);
  assert.equal(now().snoozeUntil, "2026-11-21");
  assert.equal(inboxBucket(now(), "2026-11-20"), "snoozed");
  assert.equal(inboxBucket(now(), "2026-11-21"), "new", "wakes on the day");
  // Just before midnight in Detroit it is still Nov 20 in Detroit but Nov 21 in UTC: tomorrow must still be allowed, today not.
  const lateNight = Date.parse("2026-11-21T03:30:00Z");
  assert.equal(act({ op: "snooze", until: "2026-11-20" }, lateNight).status, 400);
  assert.equal(act({ op: "snooze", until: "2026-11-21" }, lateNight).status, 200);
  // Deciding clears a snooze; so does waking it.
  assert.equal(act({ op: "snooze", until: "2026-12-01" }).status, 200);
  assert.equal(act({ op: "snooze", until: null }).status, 200);
  assert.equal(now().snoozeUntil, undefined);
  assert.equal(act({ op: "snooze", until: "2026-12-01" }).status, 200);
  assert.equal(act({ op: "review", status: "interested" }).status, 200);
  assert.equal(now().snoozeUntil, undefined);
  assert.equal(inboxBucket(now(), "2026-11-20"), "interested");
  // A full edit keeps source and review.
  const edited = patchJob(list, job.id, { notes: "Call back Monday." }, NOW);
  assert.equal(edited.body.review, "interested");
  assert.deepEqual(edited.body.source, { role: "role-finder", name: "Scout" });
});

test("a job with blockers is an inbox job and a plain job is not", () => {
  const plain = createJob([], { company: "Northwind (example)", title: "Analyst" }, NOW).body;
  const blocked = createJob([], { company: "Contoso (example)", title: "Planner", blockers: ["Waiting on a reference"] }, NOW).body;
  assert.equal(inboxBucket(plain, "2026-11-20"), "");
  assert.equal(inboxBucket(blocked, "2026-11-20"), "new");
  assert.deepEqual(pipelineJobs([plain, blocked]).length, 2, "blocked jobs stay in the pipeline too");
  const decided = patchJob([blocked], blocked.id, { op: "review", status: "pass" }, NOW).body;
  assert.equal(inboxBucket(decided, "2026-11-20"), "pass");
});

test("the same roles land on Upstash (one key) and libSQL (one row each), repeats skipped", async () => {
  const fake = await startFakeUpstash();
  const client = createClient({ url: ":memory:" });
  try {
    await migrateLibsql({ client, url: ":memory:", test: true });
    const upstash = createUpstashStore({ url: fake.url, token: fake.token, env: { VERCEL_ENV: "preview" } });
    const env = { NODE_ENV: "production", UPSTASH_REDIS_REST_URL: fake.url, UPSTASH_REDIS_REST_TOKEN: fake.token, JOEHUB_LIBSQL_URL: "libsql://example.turso.io", JOEHUB_BACKEND_JOBS: "sqlite" };
    const sqlite = createRuntime(env, { sqliteClient: client }).store;
    for (const store of [upstash, sqlite]) {
      const source = { role: "role-finder", name: "Scout" };
      const drafts = parseFoundRoles({ roles: [ROLE_A, ROLE_B] }).roles;
      assert.deepEqual((await store.ingestRoles(drafts, source, NOW)).body, { added: 2, duplicates: 0 });
      assert.deepEqual((await store.ingestRoles(drafts, source, NOW + 1000)).body, { added: 0, duplicates: 2 });
      const { jobs } = await store.listJobs();
      assert.equal(jobs.length, 2);
      const id = jobs.find((job) => job.title === "Planner").id;
      const decided = await store.patchJob(id, { op: "review", status: "save" }, NOW + 2000);
      assert.equal(decided.status, 200);
      assert.equal((await store.listJobs()).jobs.find((job) => job.id === id).review, "save");
    }
    assert.equal(Number((await client.execute("SELECT COUNT(*) AS n FROM jobs_docs")).rows[0].n), 2);
    const writes = fake.commands.filter((args) => args[0] === "SET" && String(args[1]).includes("jobs"));
    assert.ok(writes.every((args) => String(args[1]).endsWith("joehub:jobs:list")));
  } finally {
    client.close();
    await fake.stop();
  }
});
