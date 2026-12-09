import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@libsql/client";
import { handleJobPatch, handleJobsPost } from "../lib/api.mjs";
import { createJob, installMemoryJobs, MAX_EVENTS, patchJob } from "../lib/jobs.mjs";
import { createLimiter } from "../lib/ratelimit.mjs";
import { seal } from "../lib/sessions.mjs";
import { createRuntime } from "../lib/store.mjs";
import { createUpstashStore } from "../lib/store-upstash.mjs";
import { migrateLibsql } from "../scripts/libsql-migrate.mjs";
import { startFakeUpstash } from "./support/fakes.mjs";

// JG and JH. Fictional names only (example.com addresses). Jobs is live in production.
const NOW = Date.parse("2026-12-08T12:00:00Z");
const ROLE = { company: "Northwind Traders (example)", title: "Operations Analyst" };
const SECRET = "jobs-history-secret";

const fresh = () => createJob([], ROLE, NOW);
const ok = (result) => {
  assert.equal(result.status, 200, JSON.stringify(result.body));
  return result;
};
const refused = (result, field) => {
  assert.deepEqual([result.status, result.body.field], [400, field], JSON.stringify(result.body));
};

test("creating a job records one created event, stamped by the server", () => {
  const made = fresh();
  assert.equal(made.body.events.length, 1);
  assert.deepEqual([made.body.events[0].kind, made.body.events[0].at], ["created", new Date(NOW).toISOString()]);
});

test("a stage or outcome change records from and to; nothing changed records nothing", () => {
  const made = fresh();
  const staged = ok(patchJob(made.jobs, made.body.id, { stage: "applied" }, NOW + 1000));
  assert.deepEqual(staged.body.events.map((e) => e.text).sort(), ["Added", "Stage: Saved → Applied"]);
  const both = ok(patchJob(staged.jobs, made.body.id, { stage: "interviewing", outcome: "withdrawn" }, NOW + 2000));
  assert.equal(both.body.events.length, 4);
  assert.ok(both.body.events.some((e) => e.text === "Outcome: Open → Withdrawn"));
  const same = ok(patchJob(both.jobs, made.body.id, { stage: "interviewing", outcome: "withdrawn", notes: "just a note" }, NOW + 3000));
  assert.equal(same.body.events.length, 4, "same stage and outcome: nothing recorded");
  const reopened = ok(patchJob(same.jobs, made.body.id, { outcome: null }, NOW + 4000));
  assert.ok(reopened.body.events.some((e) => e.text === "Outcome: Withdrawn → Open"));
  // A refused edit records nothing.
  const bad = patchJob(reopened.jobs, made.body.id, { stage: "offer", title: "" }, NOW + 5000);
  refused(bad, "title");
  assert.equal(bad.jobs, reopened.jobs);
});

test("a job from before history has none, and shows none until something is recorded", () => {
  const old = [{ id: "job-old-1", company: "Acme (example)", title: "Planner", location: "", link: "", notes: "", stage: "saved", outcome: null, createdAt: 1, updatedAt: 1 }];
  const noted = ok(patchJob(old, "job-old-1", { notes: "x" }, NOW));
  assert.equal(noted.body.events, undefined, "nothing invented");
  assert.equal(noted.body.contacts, undefined);
  const moved = ok(patchJob(old, "job-old-1", { stage: "applied" }, NOW));
  assert.deepEqual(moved.body.events.map((e) => e.kind), ["stage"]);
});

test("manual events: a date and a short note, never in the future", () => {
  const made = fresh();
  const add = (body, now = NOW + 1) => patchJob(made.jobs, made.body.id, { op: "addEvent", ...body }, now);
  const added = ok(add({ date: "2026-12-05", note: "  Phone screen  " }));
  const manual = added.body.events.find((e) => e.kind === "manual");
  assert.deepEqual([manual.text, manual.date], ["Phone screen", "2026-12-05"]);
  ok(add({ date: "2026-12-08", note: "Today is fine" }));
  refused(add({ date: "2026-12-09", note: "Tomorrow" }), "date");
  refused(add({ date: "2027-01-01", note: "Next year" }), "date");
  refused(add({ date: "2026-02-30", note: "Not a day" }), "date");
  refused(add({ date: "12/05/2026", note: "Wrong shape" }), "date");
  refused(add({ note: "No date" }), "date");
  refused(add({ date: "2026-12-05", note: "   " }), "note");
  refused(add({ date: "2026-12-05", note: "n".repeat(141) }), "note");
  ok(add({ date: "2026-12-05", note: "n".repeat(140) }));
  refused(patchJob(made.jobs, made.body.id, { op: "nonsense" }, NOW), "op");
});

test("only a manual event can be deleted, never a recorded one", () => {
  const made = fresh();
  const added = ok(patchJob(made.jobs, made.body.id, { op: "addEvent", date: "2026-12-01", note: "Intro call" }, NOW + 1));
  const manual = added.body.events.find((e) => e.kind === "manual");
  const recorded = added.body.events.find((e) => e.kind === "created");
  refused(patchJob(added.jobs, made.body.id, { op: "deleteEvent", eventId: recorded.id }, NOW + 2), "eventId");
  refused(patchJob(added.jobs, made.body.id, { op: "deleteEvent", eventId: "ev-nope" }, NOW + 2), "eventId");
  const gone = ok(patchJob(added.jobs, made.body.id, { op: "deleteEvent", eventId: manual.id }, NOW + 2));
  assert.deepEqual(gone.body.events.map((e) => e.kind), ["created"]);
});

test("history keeps the newest 200", () => {
  let jobs = fresh().jobs;
  const id = jobs[0].id;
  for (let i = 0; i < MAX_EVENTS + 20; i += 1) {
    const day = `2026-${String(1 + Math.floor(i / 28)).padStart(2, "0")}-${String(1 + (i % 28)).padStart(2, "0")}`;
    jobs = ok(patchJob(jobs, id, { op: "addEvent", date: day, note: `Event ${i}` }, NOW + i)).jobs;
  }
  const events = jobs[0].events;
  assert.equal(events.length, MAX_EVENTS);
  assert.ok(events.some((e) => e.text === `Event ${MAX_EVENTS + 19}`), "the newest stays");
  assert.ok(!events.some((e) => e.text === "Event 0"), "the oldest went");
});

const CONTACT = { name: "  Alex Rivera (example)  ", role: "Recruiter", email: "alex@example.com", phone: "+1 (555) 010-0100", note: "Prefers email." };

test("contacts: required name, validated email and phone, edit and delete", () => {
  const made = fresh();
  const add = (body) => patchJob(made.jobs, made.body.id, { op: "addContact", ...body }, NOW + 1);
  const added = ok(add(CONTACT));
  const contact = added.body.contacts[0];
  assert.deepEqual([contact.name, contact.role, contact.email, contact.phone, contact.note], ["Alex Rivera (example)", "Recruiter", "alex@example.com", "+1 (555) 010-0100", "Prefers email."]);
  ok(add({ name: "Sam (example)" }));
  refused(add({}), "name");
  refused(add({ name: "   " }), "name");
  refused(add({ name: "n".repeat(81) }), "name");
  ok(add({ name: "n".repeat(80) }));
  refused(add({ name: "A", role: "r".repeat(81) }), "role");
  refused(add({ name: "A", email: "not-an-email" }), "email");
  refused(add({ name: "A", email: "a@b" }), "email");
  refused(add({ name: "A", phone: "call me maybe" }), "phone");
  refused(add({ name: "A", note: "n".repeat(501) }), "note");
  refused(add({ name: 7 }), "name");
  const edited = ok(patchJob(added.jobs, made.body.id, { op: "editContact", contactId: contact.id, ...CONTACT, name: "Alex R. (example)", email: "" }, NOW + 2));
  assert.deepEqual([edited.body.contacts[0].name, edited.body.contacts[0].email, edited.body.contacts[0].id], ["Alex R. (example)", "", contact.id]);
  refused(patchJob(added.jobs, made.body.id, { op: "editContact", contactId: "ct-nope", name: "A" }, NOW + 2), "contactId");
  const removed = ok(patchJob(added.jobs, made.body.id, { op: "deleteContact", contactId: contact.id }, NOW + 2));
  assert.deepEqual(removed.body.contacts, []);
});

function withContact() {
  const made = fresh();
  const added = ok(patchJob(made.jobs, made.body.id, { op: "addContact", ...CONTACT }, NOW + 1));
  return { id: made.body.id, jobs: added.jobs, contactId: added.body.contacts[0].id };
}

test("messages: date, direction, contact and text are checked; a message adds a history event", () => {
  const { id, jobs, contactId } = withContact();
  const add = (body, list = jobs) => patchJob(list, id, { op: "addMessage", date: "2026-12-07", direction: "in", contactId, text: "Can we talk Thursday?", ...body }, NOW + 2);
  const incoming = ok(add({}));
  assert.deepEqual([incoming.body.messages[0].direction, incoming.body.messages[0].contactId], ["in", contactId]);
  const event = incoming.body.events.find((e) => e.kind === "message");
  assert.deepEqual([event.text, event.date], ["Message from Alex Rivera (example)", "2026-12-07"]);
  const outgoing = ok(add({ direction: "out", text: "Thursday works." }, incoming.jobs));
  assert.ok(outgoing.body.events.some((e) => e.text === "Message to Alex Rivera (example)"));
  assert.equal(outgoing.body.messages.length, 2);
  assert.ok(ok(add({ contactId: "" })).body.events.some((e) => e.text === "Message received"));
  refused(add({ date: "2026-12-09" }), "date");
  refused(add({ date: undefined }), "date");
  refused(add({ direction: "sideways" }), "direction");
  refused(add({ contactId: "ct-nope" }), "contactId");
  refused(add({ text: "  " }), "text");
  refused(add({ text: "t".repeat(2001) }), "text");
  ok(add({ text: "t".repeat(2000) }));
  // Edit keeps the history as it was; delete removes the message and keeps its history line.
  const messageId = incoming.body.messages[0].id;
  const edited = ok(patchJob(incoming.jobs, id, { op: "editMessage", messageId, date: "2026-12-06", direction: "in", contactId, text: "Can we talk Friday?" }, NOW + 3));
  assert.deepEqual([edited.body.messages[0].text, edited.body.events.length], ["Can we talk Friday?", incoming.body.events.length]);
  refused(patchJob(incoming.jobs, id, { op: "editMessage", messageId: "ms-nope", date: "2026-12-06", direction: "in", text: "x" }, NOW + 3), "messageId");
  const removed = ok(patchJob(incoming.jobs, id, { op: "deleteMessage", messageId }, NOW + 3));
  assert.deepEqual([removed.body.messages.length, removed.body.events.some((e) => e.kind === "message")], [0, true]);
});

test("deleting a contact keeps their messages, without a name", () => {
  const { id, jobs, contactId } = withContact();
  const said = ok(patchJob(jobs, id, { op: "addMessage", date: "2026-12-07", direction: "in", contactId, text: "Hello" }, NOW + 2));
  const removed = ok(patchJob(said.jobs, id, { op: "deleteContact", contactId }, NOW + 3));
  assert.deepEqual([removed.body.contacts.length, removed.body.messages.length, removed.body.messages[0].contactId], [0, 1, ""]);
});

test("a full edit never wipes history, contacts or messages", () => {
  const { id, jobs, contactId } = withContact();
  const said = ok(patchJob(jobs, id, { op: "addMessage", date: "2026-12-07", direction: "out", contactId, text: "Hello" }, NOW + 2));
  const edited = ok(patchJob(said.jobs, id, { title: "Lead Analyst", notes: "n" }, NOW + 3));
  assert.deepEqual([edited.body.contacts.length, edited.body.messages.length, edited.body.events.length], [1, 1, said.body.events.length]);
});

async function journey(store, label) {
  const made = await store.createJob(ROLE, NOW);
  const id = made.body.id;
  assert.deepEqual(made.body.events.map((e) => e.kind), ["created"], label);
  assert.equal((await store.patchJob(id, { stage: "applied" }, NOW + 1)).status, 200, label);
  assert.equal((await store.patchJob(id, { op: "addEvent", date: "2026-12-02", note: "Phone screen" }, NOW + 2)).status, 200, label);
  const contact = await store.patchJob(id, { op: "addContact", ...CONTACT }, NOW + 3);
  assert.equal(contact.status, 200, `${label}: ${JSON.stringify(contact.body)}`);
  const contactId = contact.body.contacts[0].id;
  assert.equal((await store.patchJob(id, { op: "addMessage", date: "2026-12-03", direction: "in", contactId, text: "Hello there" }, NOW + 4)).status, 200, label);
  const bad = await store.patchJob(id, { op: "addMessage", date: "2999-01-01", direction: "in", text: "x" }, NOW + 5);
  assert.deepEqual([bad.status, bad.body.field], [400, "date"], label);
  const back = (await store.listJobs()).jobs.find((job) => job.id === id);
  assert.deepEqual(back.events.map((e) => e.text).sort(), ["Added", "Message from Alex Rivera (example)", "Phone screen", "Stage: Saved → Applied"], label);
  assert.deepEqual([back.contacts.length, back.messages.length, back.messages[0].text], [1, 1, "Hello there"], label);
  const manual = back.events.find((e) => e.kind === "manual");
  assert.equal((await store.patchJob(id, { op: "deleteEvent", eventId: manual.id }, NOW + 6)).status, 200, label);
  assert.equal((await store.patchJob(id, { op: "deleteMessage", messageId: back.messages[0].id }, NOW + 7)).status, 200, label);
  const last = (await store.listJobs()).jobs.find((job) => job.id === id);
  assert.deepEqual([last.events.length, last.messages.length, last.contacts.length], [3, 0, 1], label);
}

test("memory store: history, contacts and messages round-trip", async () => {
  await journey(installMemoryJobs({}), "memory");
});

test("upstash store: history, contacts and messages round-trip", async () => {
  const fake = await startFakeUpstash();
  try {
    await journey(createUpstashStore({ url: fake.url, token: fake.token, env: { VERCEL_ENV: "preview" } }), "upstash");
  } finally {
    await fake.stop();
  }
});

test("libsql store: history, contacts and messages round-trip", async () => {
  const fake = await startFakeUpstash();
  const client = createClient({ url: ":memory:" });
  try {
    await migrateLibsql({ client, url: ":memory:", test: true });
    const env = { NODE_ENV: "production", UPSTASH_REDIS_REST_URL: fake.url, UPSTASH_REDIS_REST_TOKEN: fake.token, JOEHUB_LIBSQL_URL: "libsql://example.turso.io", JOEHUB_BACKEND_JOBS: "sqlite" };
    await journey(createRuntime(env, { sqliteClient: client }).store, "libsql");
  } finally {
    client.close();
    await fake.stop();
  }
});

test("the route takes the ops, names the field in a 400, and works in production", async () => {
  const env = { NODE_ENV: "development", JOEHUB_SESSION_SECRET: SECRET };
  const runtime = createRuntime(env);
  const session = { id: "session-history", deviceId: "device-history", createdAt: NOW, expiresAt: NOW + 14 * 24 * 60 * 60 * 1000, revoked: false, owner: "owner-subject", label: "browser" };
  await runtime.store.putSession(session, NOW);
  const cookie = seal(SECRET, session.id);
  const headers = { get: (name) => (String(name || "").toLowerCase() === "cookie" ? `joehub_session=${cookie}` : "") };
  const limiter = createLimiter(200);
  const ip = "203.0.113.78";
  const made = await handleJobsPost(ROLE, headers, env, runtime.store, limiter, NOW, ip);
  const id = made.body.id;
  const good = await handleJobPatch(id, { op: "addEvent", date: "2026-12-01", note: "Intro call" }, headers, env, runtime.store, limiter, NOW + 1, ip);
  assert.deepEqual([good.status, good.body.events.length], [200, 2]);
  const bad = await handleJobPatch(id, { op: "addEvent", date: "2030-01-01", note: "Later" }, headers, env, runtime.store, limiter, NOW + 1, ip);
  assert.deepEqual([bad.status, bad.body.field], [400, "date"]);
  const live = await handleJobPatch(id, { op: "addEvent", date: "2026-12-01", note: "x" }, headers, { ...env, VERCEL_ENV: "production" }, runtime.store, limiter, NOW + 1, ip);
  assert.equal(live.status, 200);
});

// IA: interview notes on an event.
test("IA: notes save on a manual or stage event, clear when emptied, and old events read cleanly", () => {
  const made = fresh();
  const staged = ok(patchJob(made.jobs, made.body.id, { stage: "interviewing" }, NOW + 1));
  const added = ok(patchJob(staged.jobs, made.body.id, { op: "addEvent", date: "2026-12-05", note: "Phone screen" }, NOW + 2));
  const manual = added.body.events.find((e) => e.kind === "manual");
  const stage = added.body.events.find((e) => e.kind === "stage");
  assert.equal(manual.notes, undefined, "an event with no notes has no notes key");
  const saved = ok(patchJob(added.jobs, made.body.id, { op: "editEventNotes", eventId: manual.id, notes: "  Prep: team size\nAsk: roadmap  " }, NOW + 3));
  assert.equal(saved.body.events.find((e) => e.id === manual.id).notes, "Prep: team size\nAsk: roadmap");
  assert.equal(saved.body.events.length, added.body.events.length, "no event added or lost");
  const onStage = ok(patchJob(saved.jobs, made.body.id, { op: "editEventNotes", eventId: stage.id, notes: "Next: send portfolio" }, NOW + 4));
  assert.equal(onStage.body.events.find((e) => e.id === stage.id).notes, "Next: send portfolio");
  const cleared = ok(patchJob(onStage.jobs, made.body.id, { op: "editEventNotes", eventId: manual.id, notes: "   " }, NOW + 5));
  assert.equal("notes" in cleared.body.events.find((e) => e.id === manual.id), false);
  // A full edit keeps notes.
  const edited = ok(patchJob(onStage.jobs, made.body.id, { title: "Senior Analyst" }, NOW + 6));
  assert.equal(edited.body.events.find((e) => e.id === manual.id).notes, "Prep: team size\nAsk: roadmap");
});

test("IA: a too-long note, a bad type, a missing event and a recorded kind are refused and change nothing", () => {
  const made = fresh();
  const added = ok(patchJob(made.jobs, made.body.id, { op: "addEvent", date: "2026-12-05", note: "Onsite" }, NOW + 1));
  const manual = added.body.events.find((e) => e.kind === "manual");
  const created = added.body.events.find((e) => e.kind === "created");
  const edit = (body) => patchJob(added.jobs, made.body.id, { op: "editEventNotes", ...body }, NOW + 2);
  const long = edit({ eventId: manual.id, notes: "n".repeat(4001) });
  refused(long, "notes");
  assert.match(long.body.detail, /4000 characters/);
  assert.equal(long.jobs, added.jobs, "list unchanged");
  ok(edit({ eventId: manual.id, notes: "n".repeat(4000) }));
  refused(edit({ eventId: manual.id, notes: 5 }), "notes");
  refused(edit({ eventId: "ev-missing", notes: "x" }), "eventId");
  refused(edit({ eventId: created.id, notes: "x" }), "eventId");
});

test("IA: through the route a note saves, a long one is a 400, and a failed write leaves the stored value alone", async () => {
  const fake = await startFakeUpstash();
  try {
    const store = createUpstashStore({ url: fake.url, token: fake.token, env: { VERCEL_ENV: "preview" } });
    const made = await store.createJob(ROLE, NOW);
    const id = made.body.id;
    const added = await store.patchJob(id, { op: "addEvent", date: "2026-12-05", note: "Phone screen" }, NOW + 1);
    const eventId = added.body.events.find((e) => e.kind === "manual").id;
    const saved = await store.patchJob(id, { op: "editEventNotes", eventId, notes: "Ask about the team" }, NOW + 2);
    assert.equal(saved.status, 200);
    const stored = () => store.listJobs().then((r) => r.jobs.find((j) => j.id === id).events.find((e) => e.id === eventId).notes);
    assert.equal(await stored(), "Ask about the team");
    const tooLong = await store.patchJob(id, { op: "editEventNotes", eventId, notes: "n".repeat(4001) }, NOW + 3);
    assert.deepEqual([tooLong.status, tooLong.body.field], [400, "notes"]);
    assert.equal(await stored(), "Ask about the team");
    fake.failSetsAt(fake.counts.set);
    await assert.rejects(store.patchJob(id, { op: "editEventNotes", eventId, notes: "changed" }, NOW + 4));
    fake.failSetsAt(null);
    assert.equal(await stored(), "Ask about the team", "a failed save changes nothing");
  } finally {
    await fake.stop();
  }
});

test("IA: saving the same notes changes nothing and writes nothing; another job's event id is a 400; length counts UTF-16 units like the box", async () => {
  const made = fresh();
  const added = ok(patchJob(made.jobs, made.body.id, { op: "addEvent", date: "2026-12-05", note: "Phone screen" }, NOW + 1));
  const eventId = added.body.events.find((e) => e.kind === "manual").id;
  const saved = ok(patchJob(added.jobs, made.body.id, { op: "editEventNotes", eventId, notes: "Ask about scope" }, NOW + 2));
  const same = ok(patchJob(saved.jobs, made.body.id, { op: "editEventNotes", eventId, notes: "  Ask about scope \n" }, NOW + 3));
  assert.equal(same.jobs, saved.jobs, "list untouched");
  assert.equal(same.unchanged, true);
  assert.equal(same.body.updatedAt, saved.body.updatedAt, "updatedAt not bumped");
  const none = ok(patchJob(added.jobs, made.body.id, { op: "editEventNotes", eventId, notes: "" }, NOW + 3));
  assert.equal(none.unchanged, true, "empty over nothing is no change either");
  // An event id from another job is not found here.
  const other = createJob(saved.jobs, { company: "Contoso (example)", title: "Buyer" }, NOW + 4, "other001");
  const foreign = patchJob(other.jobs, other.body.id, { op: "editEventNotes", eventId, notes: "x" }, NOW + 5);
  refused(foreign, "eventId");
  assert.equal(foreign.jobs, other.jobs);
  // 4000 UTF-16 units: 2000 emoji (two units each) fit, 2001 do not.
  ok(patchJob(added.jobs, made.body.id, { op: "editEventNotes", eventId, notes: "\u{1F600}".repeat(2000) }, NOW + 6));
  refused(patchJob(added.jobs, made.body.id, { op: "editEventNotes", eventId, notes: "\u{1F600}".repeat(2001) }, NOW + 6), "notes");

  const fake = await startFakeUpstash();
  try {
    const store = createUpstashStore({ url: fake.url, token: fake.token, env: { VERCEL_ENV: "preview" } });
    const job = await store.createJob(ROLE, NOW);
    const ev = (await store.patchJob(job.body.id, { op: "addEvent", date: "2026-12-05", note: "Onsite" }, NOW + 1)).body.events.find((e) => e.kind === "manual").id;
    await store.patchJob(job.body.id, { op: "editEventNotes", eventId: ev, notes: "Prep" }, NOW + 2);
    const sets = fake.counts.set;
    const again = await store.patchJob(job.body.id, { op: "editEventNotes", eventId: ev, notes: "Prep " }, NOW + 3);
    assert.equal(again.status, 200);
    assert.equal(fake.counts.set, sets, "no SET for an unchanged save");
  } finally {
    await fake.stop();
  }
});
