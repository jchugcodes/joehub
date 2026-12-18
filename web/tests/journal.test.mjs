import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createClient } from "@libsql/client";
import { handleJournalDelete, handleJournalGet, handleJournalPatch, handleJournalPost } from "../lib/api.mjs";
import { createEntry, deleteEntry, installMemoryJournal, MAX_ENTRY_CHARS, patchEntry } from "../lib/journal.mjs";
import { streakSummary } from "../lib/journal-streaks.mjs";
import { createLimiter } from "../lib/ratelimit.mjs";
import { seal } from "../lib/sessions.mjs";
import { createRuntime } from "../lib/store.mjs";
import { createUpstashStore } from "../lib/store-upstash.mjs";
import { exportJournal } from "../scripts/journal-export.mjs";
import { applyJournalRows } from "../scripts/journal-import.mjs";
import { transformJournalSnapshot } from "../scripts/journal-transform.mjs";
import { verifyJournal } from "../scripts/journal-verify.mjs";
import { migrateLibsql } from "../scripts/libsql-migrate.mjs";
import { startFakeUpstash } from "./support/fakes.mjs";

// LB. Fictional text only. Nothing here touches real data.
const NOW = Date.parse("2026-11-20T12:00:00-05:00");
const SECRET = "journal-route-secret";
const IP = "203.0.113.78";

test("create trims, stamps the Detroit day and Joe as author, and refuses empty or oversized text", () => {
  const made = createEntry([], { text: "  Walked by the lake.  " }, NOW);
  assert.equal(made.status, 201);
  assert.match(made.body.id, /^jn-/);
  assert.deepEqual([made.body.text, made.body.createdAt, made.body.day, made.body.author], ["Walked by the lake.", NOW, "2026-11-20", "Joe"]);
  // 11:30 pm in Detroit is already the next day in UTC; the entry keeps the Detroit day.
  assert.equal(createEntry([], { text: "late" }, Date.parse("2026-11-20T23:30:00-05:00")).body.day, "2026-11-20");
  for (const body of [null, {}, { text: "" }, { text: "   \n " }, { text: 5 }, []]) {
    const result = createEntry([], body, NOW);
    assert.deepEqual([result.status, result.body.field, result.entries.length], [400, "text", 0], JSON.stringify(body));
  }
  assert.equal(createEntry([], { text: "x".repeat(MAX_ENTRY_CHARS + 1) }, NOW).status, 400);
  assert.equal(createEntry([], { text: "x".repeat(MAX_ENTRY_CHARS) }, NOW).status, 201);
});

async function journey(store, label) {
  assert.deepEqual((await store.listJournalEntries()).entries, [], label);
  const first = await store.createJournalEntry({ text: "First note (example)" }, NOW);
  const second = await store.createJournalEntry({ text: "Second note (example)\nwith a second line" }, NOW + 1000);
  assert.deepEqual([first.status, second.status], [201, 201], label);
  assert.equal((await store.createJournalEntry({ text: "  " }, NOW + 2000)).status, 400, label);
  const listed = (await store.listJournalEntries()).entries;
  assert.deepEqual(listed.map((entry) => entry.text), ["Second note (example)\nwith a second line", "First note (example)"], `${label}: newest first, refused write changed nothing`);
  assert.deepEqual(listed[1], first.body, label);
}

test("memory store: journal round-trip", async () => {
  await journey(installMemoryJournal({}), "memory");
});

test("upstash store: journal round-trip, persists across instances, and uses one key", async () => {
  const fake = await startFakeUpstash();
  try {
    const env = { VERCEL_ENV: "preview" };
    const store = createUpstashStore({ url: fake.url, token: fake.token, env });
    await journey(store, "upstash");
    const reopened = createUpstashStore({ url: fake.url, token: fake.token, env });
    assert.equal((await reopened.listJournalEntries()).entries.length, 2);
    const writes = fake.commands.filter((args) => args[0] === "SET" && String(args[1]).includes("journal"));
    assert.ok(writes.length > 0);
    assert.ok(writes.every((args) => String(args[1]).endsWith("joehub:journal:entries")), "one key");
  } finally {
    await fake.stop();
  }
});

test("libsql store: journal round-trip from the 011 migration, one row each, behind JOEHUB_BACKEND_JOURNAL", async () => {
  const fake = await startFakeUpstash();
  const client = createClient({ url: ":memory:" });
  try {
    await migrateLibsql({ client, url: ":memory:", test: true });
    const env = { NODE_ENV: "production", UPSTASH_REDIS_REST_URL: fake.url, UPSTASH_REDIS_REST_TOKEN: fake.token, JOEHUB_LIBSQL_URL: "libsql://example.turso.io" };
    const flagOff = createRuntime(env, { sqliteClient: client }).store;
    assert.equal((await flagOff.createJournalEntry({ text: "stays on upstash" }, NOW)).status, 201);
    assert.equal(Number((await client.execute("SELECT COUNT(*) AS n FROM journal_docs")).rows[0].n), 0);
    const sqlite = createRuntime({ ...env, JOEHUB_BACKEND_JOURNAL: "sqlite" }, { sqliteClient: client }).store;
    await journey(sqlite, "libsql");
    const rows = (await client.execute("SELECT web_id, body, created_at FROM journal_docs ORDER BY created_at")).rows;
    assert.equal(rows.length, 2, "one row per entry");
    assert.equal(Number(rows[0].created_at), NOW);
    assert.equal(JSON.parse(String(rows[0].body)).id, String(rows[0].web_id));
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
  const session = { id: "session-journal", deviceId: "device-journal", createdAt: NOW, expiresAt: NOW + 14 * 24 * 60 * 60 * 1000, revoked: false, owner: "owner-subject", label: "browser" };
  await runtime.store.putSession(session, NOW);
  return { env, store: runtime.store, cookie: seal(SECRET, session.id), limiter: createLimiter(200) };
}

test("journal routes need a session, answer 400 plainly, and work in production", async () => {
  const { env, store, cookie, limiter } = await openRoutes();
  const headers = headersFor(cookie);
  assert.equal((await handleJournalGet(headersFor(""), env, store, limiter, NOW, IP)).status, 401);
  assert.equal((await handleJournalPost({ text: "hi" }, headersFor(""), env, store, limiter, NOW, IP)).status, 401);
  assert.deepEqual((await handleJournalGet(headers, env, store, limiter, NOW, IP)).body.entries, []);

  const bad = await handleJournalPost({ text: "  " }, headers, env, store, limiter, NOW, IP);
  assert.deepEqual([bad.status, bad.body.field], [400, "text"]);
  assert.equal((await handleJournalPost(null, headers, env, store, limiter, NOW, IP)).status, 400);

  const made = await handleJournalPost({ text: "A quiet evening (example)" }, headers, env, store, limiter, NOW, IP);
  assert.equal(made.status, 201);
  assert.deepEqual((await handleJournalGet(headers, env, store, limiter, NOW, IP)).body.entries.map((entry) => entry.id), [made.body.id]);

  const broken = { ...store, createJournalEntry: async () => { throw new Error("down"); } };
  assert.equal((await handleJournalPost({ text: "x" }, headers, env, broken, limiter, NOW, IP)).status, 503);

  // Journal is live (Dec 17): production serves a signed-in session and still refuses a missing one.
  const production = { ...env, VERCEL_ENV: "production" };
  assert.equal((await handleJournalGet(headers, production, store, limiter, NOW, IP)).status, 200);
  assert.equal((await handleJournalPost({ text: "In production (example)" }, headers, production, store, limiter, NOW, IP)).status, 201);
  assert.equal((await handleJournalGet(headersFor(""), production, store, limiter, NOW, IP)).status, 401);
  assert.equal((await handleJournalPost({ text: "nope" }, headersFor(""), production, store, limiter, NOW, IP)).status, 401);
  assert.equal((await store.listJournalEntries()).entries.length, 2);
});

test("cutover scripts carry journal entries: export, transform, import and verify agree", async () => {
  const fake = await startFakeUpstash();
  const client = createClient({ url: ":memory:" });
  try {
    const env = { VERCEL_ENV: "preview" };
    const upstash = createUpstashStore({ url: fake.url, token: fake.token, env });
    await upstash.createJournalEntry({ text: "One (example)" }, NOW);
    await upstash.createJournalEntry({ text: "Two (example)" }, NOW + 5000);
    const dir = await mkdtemp(join(tmpdir(), "journal-cutover-"));
    const out = join(dir, "snapshot.json");
    const exported = await exportJournal({ url: fake.url, token: fake.token, prefixEnv: {}, out });
    assert.equal(exported.entries, 2);
    const snapshot = JSON.parse(await readFile(out, "utf8"));
    const rows = transformJournalSnapshot(snapshot);
    assert.equal(rows.entries.length, 2);
    assert.throws(() => transformJournalSnapshot({ kind: "other", entries: [] }), /not a journal export/);
    assert.throws(() => transformJournalSnapshot({ ...snapshot, entries: [{ id: "a" }] }), /incomplete/);
    await migrateLibsql({ client, url: ":memory:", test: true });
    await applyJournalRows(client, rows);
    await assert.rejects(() => applyJournalRows(client, rows), /already has journal entries/);
    assert.deepEqual(await verifyJournal(snapshot, client), { ok: true, entries: 2, ids: [] });
    await client.execute("DELETE FROM journal_docs WHERE web_id = ?", [rows.entries[0].web_id]);
    const broken = await verifyJournal(snapshot, client);
    assert.equal(broken.ok, false);
  } finally {
    client.close();
    await fake.stop();
  }
});

// Dec 17: edit and delete. An imported entry (fictional) carries extra fields that an edit must keep.
const IMPORTED = {
  id: "notion-example-1",
  text: "Wins: Fixed the bike (example)\n\nNotes: Rain all day (example)",
  createdAt: NOW - 86400000,
  day: "2026-11-19",
  author: "Joe",
  source: "notion",
  workout: true,
  sleepHours: 7.5,
};

test("patch keeps every other field, stamps updatedAt, and refuses blank or unknown", () => {
  const edited = patchEntry([IMPORTED], IMPORTED.id, { text: "  Wins: Fixed the bike and the gate (example)  ", author: "Someone", day: "1999-01-01" }, NOW);
  assert.equal(edited.status, 200);
  assert.deepEqual(edited.body, { ...IMPORTED, text: "Wins: Fixed the bike and the gate (example)", updatedAt: NOW }, "only text and updatedAt change");
  for (const body of [null, {}, { text: "" }, { text: "  " }, { text: 3 }]) {
    const refused = patchEntry([IMPORTED], IMPORTED.id, body, NOW);
    assert.deepEqual([refused.status, refused.body.field, refused.entries[0]], [400, "text", IMPORTED], JSON.stringify(body));
  }
  assert.equal(patchEntry([IMPORTED], IMPORTED.id, { text: "x".repeat(MAX_ENTRY_CHARS + 1) }, NOW).status, 400);
  for (const id of ["missing", "", null, 5, "x".repeat(201)]) assert.equal(patchEntry([IMPORTED], id, { text: "hi" }, NOW).status, 404, String(id));
  assert.equal(deleteEntry([IMPORTED], "missing").status, 404);
  const gone = deleteEntry([IMPORTED], IMPORTED.id);
  assert.deepEqual([gone.status, gone.body, gone.entries], [200, { deleted: true, id: IMPORTED.id }, []]);
});

async function editJourney(store, label, seedImported) {
  await seedImported(IMPORTED);
  const today = await store.createJournalEntry({ text: "Today (example)" }, NOW);
  const bot = await store.createJournalEntry({ text: "Check-in from a bot (example)" }, NOW - 1000, "Cato");
  assert.equal(bot.body.author, "Cato", label);
  // Two days in a row: the imported entry yesterday and two today.
  assert.equal(streakSummary((await store.listJournalEntries()).entries, NOW).current.length, 2, label);

  const edited = await store.patchJournalEntry(IMPORTED.id, { text: "Wins: Edited (example)" }, NOW + 5);
  assert.equal(edited.status, 200, label);
  const botEdit = await store.patchJournalEntry(bot.body.id, { text: "Bot check-in, edited by Joe (example)" }, NOW + 6);
  assert.deepEqual([botEdit.status, botEdit.body.author], [200, "Cato"], `${label}: Joe can edit a bot entry and it stays the bot's`);
  assert.equal((await store.patchJournalEntry(IMPORTED.id, { text: "   " }, NOW + 7)).status, 400, label);
  assert.equal((await store.patchJournalEntry("missing", { text: "hi" }, NOW + 8)).status, 404, label);
  assert.equal((await store.deleteJournalEntry("missing")).status, 404, label);

  const listed = (await store.listJournalEntries()).entries;
  const saved = listed.find((entry) => entry.id === IMPORTED.id);
  assert.deepEqual(saved, { ...IMPORTED, text: "Wins: Edited (example)", updatedAt: NOW + 5 }, `${label}: extra fields kept, refused edit changed nothing`);

  const deleted = await store.deleteJournalEntry(IMPORTED.id);
  assert.deepEqual([deleted.status, deleted.body.deleted], [200, true], label);
  assert.equal((await store.deleteJournalEntry(bot.body.id)).status, 200, `${label}: Joe can delete a bot entry`);
  const after = (await store.listJournalEntries()).entries;
  assert.deepEqual(after.map((entry) => entry.id), [today.body.id], label);
  const streak = streakSummary(after, NOW);
  assert.deepEqual([streak.current.length, streak.longest.length], [1, 1], `${label}: the streak drops the deleted day`);
}

test("memory store: edit and delete", async () => {
  let store = null;
  await editJourney(
    {
      listJournalEntries: (...a) => store.listJournalEntries(...a),
      createJournalEntry: (...a) => store.createJournalEntry(...a),
      patchJournalEntry: (...a) => store.patchJournalEntry(...a),
      deleteJournalEntry: (...a) => store.deleteJournalEntry(...a),
    },
    "memory",
    async (entry) => {
      store = installMemoryJournal({}, [entry]);
    },
  );
});

test("upstash store: edit and delete on the one key", async () => {
  const fake = await startFakeUpstash();
  try {
    const store = createUpstashStore({ url: fake.url, token: fake.token, env: { VERCEL_ENV: "preview" } });
    await editJourney(store, "upstash", async (entry) => {
      await store.listJournalEntries();
      const key = fake.commands.filter((args) => args[0] === "GET" && String(args[1]).endsWith("journal:entries")).pop()[1];
      await fetch(fake.url, { method: "POST", headers: { authorization: `Bearer ${fake.token}`, "content-type": "application/json" }, body: JSON.stringify(["SET", key, JSON.stringify([entry])]) });
    });
  } finally {
    await fake.stop();
  }
});

for (const [kind, url] of [["memory", ":memory:"], ["file", "file"]]) {
  test(`libsql store (${kind}): edit rewrites one row, delete removes it`, async () => {
    const target = url === "file" ? `file:${join(await mkdtemp(join(tmpdir(), "journal-edit-")), "hub.db")}` : url;
    const client = createClient({ url: target });
    try {
      await migrateLibsql({ client, url: target, test: true });
      const store = createRuntime({ NODE_ENV: "development", JOEHUB_BACKEND_JOURNAL: "sqlite", JOEHUB_LIBSQL_URL: "libsql://example.turso.io" }, { sqliteClient: client }).store;
      await editJourney(store, `libsql ${kind}`, async (entry) => {
        await client.execute("INSERT INTO journal_docs (web_id, body, created_at) VALUES (?, ?, ?)", [entry.id, JSON.stringify(entry), entry.createdAt]);
      });
      const rows = (await client.execute("SELECT web_id FROM journal_docs")).rows;
      assert.equal(rows.length, 1);
    } finally {
      client.close();
    }
  });
}

test("journal edit and delete routes: session, 400 by field name only, 404, and live in production", async () => {
  const { env, store, cookie, limiter } = await openRoutes();
  const headers = headersFor(cookie);
  const made = await handleJournalPost({ text: "Private words (example)" }, headers, env, store, limiter, NOW, IP);
  const id = made.body.id;
  assert.equal((await handleJournalPatch(id, { text: "x" }, headersFor(""), env, store, limiter, NOW, IP)).status, 401);
  assert.equal((await handleJournalDelete(id, headersFor(""), env, store, limiter, NOW, IP)).status, 401);

  const blank = await handleJournalPatch(id, { text: "  " }, headers, env, store, limiter, NOW, IP);
  assert.deepEqual([blank.status, blank.body.field], [400, "text"]);
  assert.doesNotMatch(JSON.stringify(blank.body), /Private|example/, "errors name the field, never the value");
  const missing = await handleJournalPatch("missing", { text: "Something (example)" }, headers, env, store, limiter, NOW, IP);
  assert.equal(missing.status, 404);
  assert.doesNotMatch(JSON.stringify(missing.body), /Something|missing/);
  assert.equal((await handleJournalDelete("missing", headers, env, store, limiter, NOW, IP)).status, 404);

  const production = { ...env, VERCEL_ENV: "production" };
  assert.equal((await handleJournalPatch(id, { text: "nope" }, headersFor(""), production, store, limiter, NOW, IP)).status, 401);
  assert.equal((await handleJournalDelete(id, headersFor(""), production, store, limiter, NOW, IP)).status, 401);
  assert.equal((await handleJournalPatch("missing", { text: "x" }, headers, production, store, limiter, NOW, IP)).status, 404);

  const edited = await handleJournalPatch(id, { text: "Changed words (example)" }, headers, env, store, limiter, NOW + 10, IP);
  assert.deepEqual([edited.status, edited.body.text, edited.body.updatedAt], [200, "Changed words (example)", NOW + 10]);
  const broken = { ...store, patchJournalEntry: async () => { throw new Error("down"); } };
  assert.equal((await handleJournalPatch(id, { text: "x" }, headers, env, broken, limiter, NOW, IP)).status, 503);
  assert.equal((await handleJournalDelete(id, headers, env, store, limiter, NOW, IP)).status, 200);
  assert.deepEqual((await handleJournalGet(headers, env, store, limiter, NOW, IP)).body.entries, []);
});
