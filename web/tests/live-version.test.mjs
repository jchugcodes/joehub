import assert from "node:assert/strict";
import test from "node:test";
import { handleVersionGet } from "../lib/api.mjs";
import { createVersionWatch, pollIfChanged } from "../lib/live-version.mjs";
import { createLimiter } from "../lib/ratelimit.mjs";
import { seal } from "../lib/sessions.mjs";
import { decide } from "../lib/gate.mjs";
import { GATE_HEADER, gateStamp } from "../lib/gate-stamp.mjs";
import { createRuntime, VERSION_WRITES, withVersions } from "../lib/store.mjs";
import { createUpstashStore, createUpstashLimiter } from "../lib/store-upstash.mjs";
import { createClient } from "@libsql/client";
import { migrateLibsql } from "../scripts/libsql-migrate.mjs";
import { startFakeUpstash } from "./support/fakes.mjs";

const SECRET = "live-version-secret-value";
const NOW = 2_000_000_000_000;

test("every write path moves its own area's version and no other", async () => {
  const calls = [];
  const fake = {};
  for (const methods of Object.values(VERSION_WRITES)) for (const name of methods) fake[name] = async () => calls.push(name);
  const store = withVersions(fake);
  const read = async () => ({ tasks: await store.getVersion("tasks"), grocery: await store.getVersion("grocery"), jobs: await store.getVersion("jobs") });
  for (const [area, methods] of Object.entries(VERSION_WRITES)) {
    for (const name of methods) {
      const before = await read();
      await store[name]();
      const after = await read();
      for (const other of Object.keys(before)) {
        if (other === area) assert.notEqual(after[other], before[other], `${name} should move ${other}`);
        else assert.equal(after[other], before[other], `${name} should not move ${other}`);
      }
    }
  }
  assert.ok(calls.length >= 18);
});

test("the real store methods that write are all covered, on the in-memory store and with the app's own calls", async () => {
  const { store } = createRuntime({});
  const tasks = await store.getVersion("tasks");
  const created = await store.createTask({ title: "Sample task" }, "", NOW, "");
  assert.notEqual(await store.getVersion("tasks"), tasks);
  let seen = await store.getVersion("tasks");
  for (const step of [
    () => store.patchTask(created.body.id, { title: "Sample task two" }, NOW + 1),
    () => store.completeTask(created.body.id, NOW + 2),
    () => store.reopenTask(created.body.id, NOW + 3),
    () => store.createList({ name: "Sample list" }, NOW + 4),
    () => store.deleteTask(created.body.id),
  ]) {
    await step();
    const next = await store.getVersion("tasks");
    assert.notEqual(next, seen);
    seen = next;
  }
  const grocery = await store.getVersion("grocery");
  const item = await store.createGrocery({ name: "Sample oats" }, "k-abcdefgh-1", NOW);
  assert.notEqual(await store.getVersion("grocery"), grocery);
  seen = await store.getVersion("grocery");
  for (const step of [
    () => store.checkGrocery(item.body.id, NOW + 1),
    () => store.uncheckGrocery(item.body.id, NOW + 2),
    () => store.patchGrocery(item.body.id, { name: "Sample oats two" }, NOW + 3),
    () => store.clearGrocery(NOW + 4),
    () => store.deleteGrocery(item.body.id),
  ]) {
    await step();
    const next = await store.getVersion("grocery");
    assert.notEqual(next, seen);
    seen = next;
  }
  // A bot's ingest goes through the same methods.
  const jobs = await store.getVersion("jobs");
  await store.ingestRoles([{ company: "Example Co", title: "Analyst", link: "https://example.com/jobs/1" }], { role: "role-finder", name: "Scout" }, NOW);
  assert.notEqual(await store.getVersion("jobs"), jobs);
  const job = await store.createJob({ company: "Example Co", title: "Clerk" }, NOW);
  seen = await store.getVersion("jobs");
  await store.patchJob(job.id || job.body?.id, { notes: "x" }, NOW + 1);
  assert.notEqual(await store.getVersion("jobs"), seen);
  // A read moves nothing.
  const quiet = await store.getVersion("tasks");
  await store.listUnfinishedTasks(NOW);
  assert.equal(await store.getVersion("tasks"), quiet);
});

test("a failed version bump never fails the write", async () => {
  const store = withVersions({
    createTask: async () => "made",
    getVersion: async () => "1",
    bumpVersion: async () => {
      throw new Error("offline");
    },
  });
  assert.equal(await store.createTask(), "made");
});

test("an unchanged version means no full load, and a moved one loads once and is remembered", async () => {
  let version = "1";
  let reads = 0;
  const watch = createVersionWatch("/x", async () => {
    reads += 1;
    return new Response(JSON.stringify({ version }), { status: 200 });
  });
  let loads = 0;
  const load = async (v) => {
    loads += 1;
    watch.mark(v);
  };
  assert.equal(await pollIfChanged(watch, load), true, "first poll has nothing remembered, so it loads");
  assert.equal(await pollIfChanged(watch, load), false);
  assert.equal(await pollIfChanged(watch, load), false);
  assert.equal(loads, 1);
  assert.equal(reads, 3);
  version = "2";
  assert.equal(await pollIfChanged(watch, load), true);
  assert.equal(await pollIfChanged(watch, load), false);
  assert.equal(loads, 2);
});

test("a version that can't be read does nothing", async () => {
  const bad = createVersionWatch("/x", async () => new Response("{}", { status: 503 }));
  const broken = createVersionWatch("/x", async () => {
    throw new Error("offline");
  });
  let loads = 0;
  assert.equal(await pollIfChanged(bad, async () => void loads++), false);
  assert.equal(await pollIfChanged(broken, async () => void loads++), false);
  assert.equal(loads, 0);
});

test("the version endpoint needs a session, is rate limited, and an idle poll costs four Upstash commands", async () => {
  const fake = await startFakeUpstash();
  try {
    const env = { JOEHUB_SESSION_SECRET: SECRET, NODE_ENV: "development" };
    const store = createUpstashStore({ url: fake.url, token: fake.token, env });
    const limiter = createUpstashLimiter(store, "api", 60, 60_000);
    const id = "a".repeat(64);
    await store.putSession({ id, deviceId: "d1", owner: "joe", createdAt: NOW - 1000, expiresAt: NOW + 86_400_000, label: "test" }, NOW);
    const cookie = `joehub_session=${seal(SECRET, id)}`;
    const headers = { cookie };
    const none = await handleVersionGet("tasks", {}, env, store, limiter, NOW, "1.1.1.1");
    assert.equal(none.status, 401);
    assert.equal((await handleVersionGet("nope", headers, env, store, limiter, NOW, "1.1.1.1")).status, 404);
    await store.bumpVersion("tasks");
    // No stamp from the gate: the route does its own full session check (INCR, session GET, cutoff GET, version GET).
    fake.commands.length = 0;
    const polled = await handleVersionGet("tasks", headers, env, store, limiter, NOW + 100, "1.1.1.1");
    assert.equal(polled.status, 200);
    assert.deepEqual(polled.body, { version: "1" });
    assert.deepEqual(fake.commands.map((args) => args[0]), ["INCR", "GET", "GET", "GET"]);
    // With the gate's stamp the route skips the second lookup: INCR and the version GET only.
    const stamp = await gateStamp(SECRET, id, NOW + 200);
    fake.commands.length = 0;
    const stamped = await handleVersionGet("tasks", { ...headers, [GATE_HEADER]: stamp }, env, store, limiter, NOW + 200, "1.1.1.1");
    assert.equal(stamped.status, 200);
    assert.deepEqual(fake.commands.map((args) => args[0]), ["INCR", "GET"]);
    // A stamp does not stand in for a cookie, a wrong stamp falls back to the full check, and a stale stamp is refused.
    assert.equal((await handleVersionGet("tasks", { [GATE_HEADER]: stamp }, env, store, limiter, NOW + 200, "1.1.1.1")).status, 401);
    assert.equal((await handleVersionGet("tasks", { ...headers, [GATE_HEADER]: "0".repeat(64) }, env, store, limiter, NOW + 200, "1.1.1.1")).status, 200);
    fake.commands.length = 0;
    await handleVersionGet("tasks", { ...headers, [GATE_HEADER]: stamp }, env, store, limiter, NOW + 10 * 60_000, "1.1.1.1");
    assert.equal(fake.commands.filter((args) => args[0] === "GET").length, 3, "a stamp from ten minutes ago is not trusted: the full session check ran");
    // A revoked session with a forged stamp is still refused.
    await store.revokeSession(id, NOW + 300);
    const forged = await handleVersionGet("tasks", { ...headers, [GATE_HEADER]: "f".repeat(64) }, env, store, limiter, NOW + 400, "1.1.1.1");
    assert.equal(forged.status, 401);
    // Rate limit: the third request in a window of two is refused.
    const tight = createLimiter(2);
    const live = { ...headers };
    await store.putSession({ id: "b".repeat(64), deviceId: "d2", owner: "joe", createdAt: NOW, expiresAt: NOW + 86_400_000, label: "t" }, NOW);
    live.cookie = `joehub_session=${seal(SECRET, "b".repeat(64))}`;
    assert.equal((await handleVersionGet("tasks", live, env, store, tight, NOW, "2.2.2.2")).status, 200);
    assert.equal((await handleVersionGet("tasks", live, env, store, tight, NOW, "2.2.2.2")).status, 200);
    assert.equal((await handleVersionGet("tasks", live, env, store, tight, NOW, "2.2.2.2")).status, 429);
  } finally {
    fake.stop();
  }
});

test("the gate refuses a missing, expired or revoked session, and stamps only a session it checked", async () => {
  const fake = await startFakeUpstash();
  try {
    const env = {
      NODE_ENV: "production",
      JOEHUB_SESSION_SECRET: SECRET,
      JOEHUB_OIDC_ISSUER: "https://issuer.example",
      JOEHUB_OIDC_CLIENT_ID: "client-test",
      JOEHUB_OIDC_CLIENT_SECRET: "client-secret-test",
      JOEHUB_OWNER_EMAIL: "owner@example.com",
      JOEHUB_OWNER_SUB: "owner-subject",
      UPSTASH_REDIS_REST_URL: fake.url,
      UPSTASH_REDIS_REST_TOKEN: fake.token,
    };
    const store = createUpstashStore({ url: fake.url, token: fake.token, env });
    const live = "c".repeat(64);
    const expired = "d".repeat(64);
    const revoked = "e".repeat(64);
    await store.putSession({ id: live, deviceId: "d1", owner: "joe", createdAt: NOW, expiresAt: NOW + 86_400_000, label: "t" }, NOW);
    await store.putSession({ id: expired, deviceId: "d2", owner: "joe", createdAt: NOW - 90_000_000, expiresAt: NOW - 1000, label: "t" }, NOW - 90_000_000);
    await store.putSession({ id: revoked, deviceId: "d3", owner: "joe", createdAt: NOW, expiresAt: NOW + 86_400_000, label: "t" }, NOW);
    await store.revokeSession(revoked, NOW + 1);
    const ask = (id) =>
      decide(new Request("http://127.0.0.1/api/tasks/version", { headers: id ? { cookie: `joehub_session=${seal(SECRET, id)}` } : {} }), env, NOW + 5000);
    const ok = await ask(live);
    assert.equal(ok.type, "next", JSON.stringify(ok));
    assert.equal(ok.verified, live);
    for (const id of [null, expired, revoked]) {
      const denied = await ask(id);
      assert.equal(denied.type, "json");
      assert.equal(denied.status, 401);
      assert.equal(denied.verified, undefined);
    }
  } finally {
    fake.stop();
  }
});

test("the pages poll the version first and the three routes exist", async () => {
  const { readFile } = await import("node:fs/promises");
  const read = (path) => readFile(new URL(path, import.meta.url), "utf8");
  for (const page of ["../app/tasks/page.tsx", "../app/grocery/page.tsx", "../components/JobsData.tsx"]) {
    assert.match(await read(page), /pollIfChanged\(/);
  }
  for (const area of ["tasks", "grocery", "jobs"]) {
    assert.match(await read(`../app/api/${area}/version/route.ts`), new RegExp(`handleVersionGet\\("${area}"`));
  }
});

test("on libSQL the same writes move the same versions, kept in the base store", async () => {
  const base = await startFakeUpstash();
  const client = createClient({ url: ":memory:" });
  try {
    await migrateLibsql({ client, url: ":memory:", test: true });
    const { store } = createRuntime(
      {
        NODE_ENV: "production",
        JOEHUB_SESSION_SECRET: SECRET,
        UPSTASH_REDIS_REST_URL: base.url,
        UPSTASH_REDIS_REST_TOKEN: base.token,
        JOEHUB_BACKEND_TASKS: "sqlite",
        JOEHUB_BACKEND_GROCERY: "sqlite",
        JOEHUB_LIBSQL_URL: "libsql://example.turso.io",
      },
      { sqliteClient: client },
    );
    assert.equal(await store.getVersion("tasks"), "0");
    const task = await store.createTask({ title: "Sample task" }, "", NOW, "");
    assert.equal(await store.getVersion("tasks"), "1");
    await store.completeTask(task.body.id, NOW + 1);
    assert.equal(await store.getVersion("tasks"), "2");
    await store.deleteTask(task.body.id);
    assert.equal(await store.getVersion("tasks"), "3");
    assert.equal(await store.getVersion("grocery"), "0");
    await store.createGrocery({ name: "Sample oats" }, "k-abcdefgh-2", NOW);
    assert.equal(await store.getVersion("grocery"), "1");
    assert.equal(await store.getVersion("tasks"), "3");
  } finally {
    base.stop();
  }
});
