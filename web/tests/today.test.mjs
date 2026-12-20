import assert from "node:assert/strict";
import test from "node:test";
import { ADD_KINDS, addRequest } from "../lib/add.mjs";
import { handleToday } from "../lib/api.mjs";
import { readInterviewAt } from "../lib/jobs.mjs";
import { installMemoryJobs } from "../lib/jobs.mjs";
import { installMemoryJournal } from "../lib/journal.mjs";
import { installMemoryGrocery } from "../lib/grocery.mjs";
import { installMemoryFinance } from "../lib/finance.mjs";
import { createLimiter } from "../lib/ratelimit.mjs";
import { createStore, login } from "../lib/sessions.mjs";
import { installMemoryTasks } from "../lib/tasks.mjs";
import {
  doneTodayCount,
  groceryCount,
  interviewAhead,
  interviewLabel,
  interviewParts,
  interviewWhen,
  journalStreak,
  moneyTile,
  nextInterview,
  openTasksInOrder,
  parseGroceryLine,
} from "../lib/today.mjs";

// TD Today. Fictional tasks, items and companies only.
// Thu, Dec 17 2026, 14:00 in Detroit (EST, UTC-5).
const NOW = Date.parse("2026-12-17T14:00:00-05:00");
const DAY = 24 * 60 * 60 * 1000;

test("the hero's order is the Tasks page's default: late first, then newest first, ties by id, Done left out", () => {
  const tasks = [
    { id: "b", title: "Water the ferns", status: "To do", createdAt: 100 },
    { id: "a", title: "Return the library book", status: "Doing", createdAt: 300 },
    { id: "c", title: "Already done", status: "Done", createdAt: 400, completedAt: NOW - 1000 },
    { id: "d", title: "Fix the bike light", status: "Blocked", createdAt: 300 },
    null,
  ];
  assert.deepEqual(openTasksInOrder(tasks).map((task) => task.id), ["a", "d", "b"]);
  assert.deepEqual(openTasksInOrder([]), []);
  assert.deepEqual(openTasksInOrder(undefined), []);
  // TG2: a late task jumps the queue, then today, then coming up, then no date.
  const dated = [
    ...tasks,
    { id: "late", title: "Renew the sample permit", status: "To do", createdAt: 50, dueDate: "2026-12-15" },
    { id: "today", title: "Pick up the sample parcel", status: "To do", createdAt: 60, dueDate: "2026-12-17" },
    { id: "soon", title: "Clean the bike chain", status: "To do", createdAt: 70, dueDate: "2026-12-20" },
  ];
  assert.deepEqual(openTasksInOrder(dated, NOW).map((task) => task.id), ["late", "today", "soon", "a", "d", "b"]);
});

test("done today counts tasks finished on the Detroit day, not the UTC day", () => {
  const tasks = [
    { id: "1", status: "Done", completedAt: NOW - 60_000 },
    // 00:30 Detroit today is 05:30 UTC: today.
    { id: "2", status: "Done", completedAt: Date.parse("2026-12-17T00:30:00-05:00") },
    // 23:30 Detroit yesterday is already Dec 17 in UTC: not today.
    { id: "3", status: "Done", completedAt: Date.parse("2026-12-16T23:30:00-05:00") },
    { id: "4", status: "To do" },
    { id: "5", status: "Done" },
  ];
  assert.equal(doneTodayCount(tasks, NOW), 2);
});

test("the journal streak counts Detroit days and keeps yesterday's run while today is unwritten", () => {
  const at = (iso) => ({ id: iso, text: "An entry", createdAt: Date.parse(iso) });
  // Dec 14, 15 and 16 in Detroit. The Dec 16 entry is 23:45 Detroit, which is Dec 17 in UTC.
  const entries = [at("2026-12-14T09:00:00-05:00"), at("2026-12-15T20:00:00-05:00"), at("2026-12-16T23:45:00-05:00")];
  const pending = journalStreak(entries, NOW);
  assert.deepEqual([pending.days, pending.todayPending], [3, true]);
  const written = journalStreak([...entries, at("2026-12-17T07:00:00-05:00")], NOW);
  assert.deepEqual([written.days, written.todayPending], [4, false]);
  // A missed day breaks it.
  assert.equal(journalStreak([at("2026-12-14T09:00:00-05:00")], NOW).days, 0);
  // The tile fills toward a week until there is a longer run.
  assert.equal(journalStreak(entries, NOW).pct, Math.round((3 / 7) * 100));
  assert.deepEqual(journalStreak([], NOW), { days: 0, longest: 0, todayPending: true, pct: 0 });
});

test("grocery counts the items not yet in the cart", () => {
  assert.deepEqual(
    groceryCount([
      { name: "Oat milk", checked: false },
      { name: "Lemons", checked: true },
      { name: "Rice", checked: false },
      { name: "Eggs", checked: true },
    ]),
    { left: 2, total: 4, pct: 50 },
  );
  assert.deepEqual(groceryCount([]), { left: 0, total: 0, pct: 0 });
  assert.deepEqual(groceryCount([{ checked: false }, null]), { left: 0, total: 0, pct: 0 });
});

test("the next interview is the soonest one ahead on an open job; past and closed ones are left out", () => {
  const jobs = [
    { id: "job-past", company: "Harbor Lane (example)", interviewAt: "2026-12-16T15:00" },
    { id: "job-earlier-today", company: "Quill & Co (example)", interviewAt: "2026-12-17T09:00" },
    { id: "job-closed", company: "Fernway (example)", outcome: "withdrawn", interviewAt: "2026-12-17T16:00" },
    { id: "job-later", company: "Lumen Labs (example)", title: "Designer", interviewAt: "2026-12-19T10:00" },
    { id: "job-next-week", company: "Northbeam (example)", interviewAt: "2026-12-30" },
    { id: "job-bad", company: "Broken (example)", interviewAt: "2026-13-01" },
    { id: "job-none", company: "Maple Studio (example)" },
  ];
  const next = nextInterview(jobs, NOW);
  assert.deepEqual([next.id, next.company, next.date, next.time, next.days, next.label], ["job-later", "Lumen Labs (example)", "2026-12-19", "10:00", 2, "Sat, 10:00"]);
  // A date with no time counts for the whole day, and sorts before a timed one that day.
  const today = nextInterview([...jobs, { id: "job-all-day", company: "Atlas (example)", interviewAt: "2026-12-17" }], NOW);
  assert.deepEqual([today.id, today.label, today.days], ["job-all-day", "Today", 0]);
  // Later today, by the Detroit clock.
  const soon = nextInterview([{ id: "job-soon", company: "Atlas (example)", interviewAt: "2026-12-17T14:30" }], NOW);
  assert.equal(soon.label, "Today, 14:30");
  assert.equal(nextInterview([{ id: "job-gone", interviewAt: "2026-12-17T13:59" }], NOW), null);
  assert.equal(nextInterview([], NOW), null);
  assert.equal(nextInterview(undefined, NOW), null);
});

test("interview times read as Detroit wall-clock, with plain labels", () => {
  assert.deepEqual(interviewParts("2026-12-19T10:00"), { date: "2026-12-19", time: "10:00" });
  assert.deepEqual(interviewParts("2026-12-19"), { date: "2026-12-19", time: "" });
  for (const bad of ["2026-02-30", "2026-12-19T24:00", "2026-12-19T10:60", "2026-12-19T10:00Z", "2026-12-19 10:00", "Dec 19", "", null, 7]) {
    assert.equal(interviewParts(bad), null, String(bad));
  }
  // 00:30 Detroit on Dec 18 is still Dec 18, though UTC is past 05:00.
  assert.equal(interviewAhead("2026-12-18", Date.parse("2026-12-18T23:30:00-05:00")), true);
  assert.equal(interviewAhead("2026-12-18", Date.parse("2026-12-19T00:30:00-05:00")), false);
  assert.equal(interviewLabel("2026-12-18", "2026-12-17"), "Tomorrow");
  assert.equal(interviewLabel("2026-12-23T08:15", "2026-12-17"), "Wed, 08:15");
  assert.equal(interviewLabel("2026-12-24", "2026-12-17"), "Dec 24");
  assert.equal(interviewWhen("2026-12-19T10:00"), "Sat, Dec 19, 10:00");
  assert.equal(interviewWhen("2027-01-04"), "Mon, Jan 4");
});

test("the interview field is optional, validated, and cleared by an empty value", () => {
  assert.deepEqual(readInterviewAt(undefined), { ok: true, value: "" });
  assert.deepEqual(readInterviewAt(null), { ok: true, value: "" });
  assert.deepEqual(readInterviewAt("  "), { ok: true, value: "" });
  assert.deepEqual(readInterviewAt(" 2026-12-19T10:00 "), { ok: true, value: "2026-12-19T10:00" });
  assert.deepEqual(readInterviewAt("2026-12-19"), { ok: true, value: "2026-12-19" });
  for (const bad of ["2026-02-29", "tomorrow", "2026-12-19T9:00", "2026-12-19T10:00:00", 20261219, {}, "1999-12-31", "2100-01-01"]) {
    const read = readInterviewAt(bad);
    assert.equal(read.ok, false, String(bad));
    assert.equal(read.field, "interviewAt");
  }
});

test("the money tile is Finance Now's Safe to spend", () => {
  assert.deepEqual(moneyTile({ empty: false, safeCents: 35_800, perDayCents: 5_100, days: 7, short: false, cashCents: 110_000 }), {
    empty: false,
    safeCents: 35_800,
    perDayCents: 5_100,
    days: 7,
    short: false,
    pct: 33,
  });
  assert.equal(moneyTile({ empty: false, safeCents: -4_000, cashCents: 10_000, short: true }).pct, 0);
  assert.equal(moneyTile(null), null);
});

test("the Add sheet sends one request through each area's create API", () => {
  assert.deepEqual(ADD_KINDS, ["Task", "Grocery", "Journal", "Job"]);
  assert.deepEqual(addRequest("Task", { text: "  Call the vet  " }), { url: "/api/tasks", idempotent: true, body: { title: "Call the vet" } });
  assert.deepEqual(addRequest("Task", { text: "Call the vet", dueToday: true, today: "2026-12-17" }), { url: "/api/tasks", idempotent: true, body: { title: "Call the vet", dueDate: "2026-12-17" } });
  assert.deepEqual(addRequest("Grocery", { text: "Oat milk, 2" }), { url: "/api/grocery", idempotent: true, body: { name: "Oat milk", quantity: "2" } });
  assert.deepEqual(addRequest("Grocery", { text: "Lemons" }), { url: "/api/grocery", idempotent: true, body: { name: "Lemons" } });
  assert.deepEqual(addRequest("Journal", { text: "A quiet day.\nGood walk." }), { url: "/api/journal/notes", idempotent: false, body: { text: "A quiet day.\nGood walk." } });
  assert.deepEqual(addRequest("Job", { text: " Lumen Labs (example) ", role: " Designer " }), { url: "/api/jobs", idempotent: false, body: { company: "Lumen Labs (example)", title: "Designer" } });
  assert.deepEqual(parseGroceryLine("Salt, pepper, 2"), { name: "Salt, pepper", quantity: "2" });
  assert.deepEqual(parseGroceryLine(", 2"), { name: ", 2", quantity: "" });
  assert.deepEqual(parseGroceryLine("Salt, pepper"), { name: "Salt, pepper", quantity: "" }, "a word after the comma stays in the name");
  assert.deepEqual(parseGroceryLine("Tomatoes, canned"), { name: "Tomatoes, canned", quantity: "" });
  assert.deepEqual(parseGroceryLine("Eggs, 12 large"), { name: "Eggs", quantity: "12 large" });
});

const devEnv = { JOEHUB_DEV_AUTH: "1", JOEHUB_SESSION_SECRET: "today-unit-secret-value", NODE_ENV: "development" };

function memoryStore() {
  return installMemoryJournal(installMemoryJobs(installMemoryFinance(installMemoryGrocery(installMemoryTasks(createStore())))));
}

test("/api/today needs a session and answers every tile in one read", async () => {
  const store = memoryStore();
  const limiter = createLimiter(60);
  const denied = await handleToday({ get: () => "" }, devEnv, store, limiter, NOW, "ip");
  assert.equal(denied.status, 401);
  const logged = login({ username: "synthetic", password: "synthetic" }, devEnv, store, NOW);
  const headers = { get: (name) => (name === "cookie" ? `joehub_session=${logged.cookie}` : "") };
  await store.createJob({ company: "Lumen Labs (example)", title: "Designer", interviewAt: "2026-12-19T10:00" }, NOW - DAY);
  await store.createJob({ company: "Harbor Lane (example)", title: "Analyst", interviewAt: "2026-12-10" }, NOW - DAY);
  await store.createJournalEntry({ text: "An example entry." }, NOW - DAY);
  const answer = await handleToday(headers, devEnv, store, limiter, NOW, "ip");
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  const body = answer.body;
  assert.equal(body.today, "2026-12-17");
  assert.ok(Array.isArray(body.tasks));
  assert.ok(body.tasks.every((task) => task.status !== "Done"));
  assert.deepEqual(body.tasks.map((task) => task.id), openTasksInOrder(body.tasks).map((task) => task.id));
  assert.equal(body.interview.next.company, "Lumen Labs (example)");
  assert.equal(body.journal.days, 1);
  assert.equal(typeof body.grocery.left, "number");
  assert.ok("safeCents" in body.money || body.money.failed === true);
  // A part that cannot be read says so instead of guessing; tasks still answer.
  const broken = Object.assign(Object.create(Object.getPrototypeOf(store)), store, { listJobs: async () => { throw new Error("down"); } });
  const partial = await handleToday(headers, devEnv, broken, limiter, NOW, "ip");
  assert.equal(partial.status, 200);
  assert.deepEqual(partial.body.interview, { failed: true });
});
