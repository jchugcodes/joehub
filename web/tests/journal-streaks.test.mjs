import assert from "node:assert/strict";
import test from "node:test";
import { addDays, entriesInRange, entryDay, streakRuns, streakSummary } from "../lib/journal-streaks.mjs";

// Fictional entries only. `at` is a day key; the entry is saved at noon UTC unless a time is given.
let n = 0;
const on = (day, extra = {}) => ({ id: `e${++n}`, text: "example", createdAt: Date.parse(`${day}T12:00:00Z`) + n, day, author: "Joe", ...extra });
const noon = (day) => Date.parse(`${day}T17:00:00Z`);

test("no entries: no streak, no longest, an all-empty recent grid", () => {
  const s = streakSummary([], noon("2026-12-09"));
  assert.equal(s.current, null);
  assert.equal(s.longest, null);
  assert.equal(s.total, 0);
  assert.equal(s.recent.length, 28);
  assert.ok(s.recent.every((cell) => cell.count === 0));
  assert.equal(streakSummary(undefined, noon("2026-12-09")).current, null);
});

test("one entry today is a 1-day streak and today is not pending", () => {
  const s = streakSummary([on("2026-12-09")], noon("2026-12-09"));
  assert.deepEqual(s.current, { start: "2026-12-09", end: "2026-12-09", length: 1 });
  assert.equal(s.todayPending, false);
  assert.deepEqual(s.longest, s.current);
});

test("several entries on one day count as one day", () => {
  const s = streakSummary([on("2026-12-08"), on("2026-12-08"), on("2026-12-08"), on("2026-12-09")], noon("2026-12-09"));
  assert.equal(s.current.length, 2);
  assert.equal(s.counts["2026-12-08"], 3);
  assert.equal(s.total, 2);
});

test("a gap ends the run and is never filled in", () => {
  const s = streakSummary([on("2026-12-05"), on("2026-12-06"), on("2026-12-08"), on("2026-12-09")], noon("2026-12-09"));
  assert.deepEqual(s.current, { start: "2026-12-08", end: "2026-12-09", length: 2 });
  assert.equal(s.counts["2026-12-07"], undefined);
  assert.equal(s.recent.find((cell) => cell.day === "2026-12-07").count, 0);
});

test("today without an entry keeps yesterday's streak and says it is pending", () => {
  const s = streakSummary([on("2026-12-07"), on("2026-12-08")], noon("2026-12-09"));
  assert.equal(s.todayPending, true);
  assert.deepEqual(s.current, { start: "2026-12-07", end: "2026-12-08", length: 2 });
});

test("two days without an entry ends the current streak, but the longest stays", () => {
  const s = streakSummary([on("2026-12-05"), on("2026-12-06"), on("2026-12-07")], noon("2026-12-09"));
  assert.equal(s.current, null);
  assert.equal(s.longest.length, 3);
});

test("a run across a month end and a year end", () => {
  const s = streakSummary([on("2026-12-30"), on("2026-12-31"), on("2027-01-01"), on("2027-01-02")], noon("2027-01-02"));
  assert.deepEqual(s.current, { start: "2026-12-30", end: "2027-01-02", length: 4 });
  const feb = streakRuns(["2028-02-28", "2028-02-29", "2028-03-01"]);
  assert.equal(feb.length, 1);
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(addDays("2026-03-01", -1), "2026-02-28");
});

test("DST change days are ordinary days", () => {
  const spring = streakRuns(["2026-03-07", "2026-03-08", "2026-03-09"]);
  assert.deepEqual(spring, [{ start: "2026-03-07", end: "2026-03-09", length: 3 }]);
  const fall = streakRuns(["2026-10-31", "2026-11-01", "2026-11-02"]);
  assert.equal(fall[0].length, 3);
  assert.equal(addDays("2026-03-07", 2), "2026-03-09");
  assert.equal(addDays("2026-11-01", 1), "2026-11-02");
});

test("entries without a stored day use their Detroit save day, around DST", () => {
  // 23:30 EST on Mar 7, then 23:59 EDT on Mar 8 (spring forward), then 00:00 EDT on Mar 9.
  const entries = [
    { id: "a", createdAt: Date.parse("2026-03-08T04:30:00Z") },
    { id: "b", createdAt: Date.parse("2026-03-09T03:59:00Z") },
    { id: "c", createdAt: Date.parse("2026-03-09T04:00:00Z") },
  ];
  assert.deepEqual(entries.map(entryDay), ["2026-03-07", "2026-03-08", "2026-03-09"]);
  const s = streakSummary(entries, Date.parse("2026-03-09T16:00:00Z"));
  assert.equal(s.current.length, 3);
  // Fall back: 23:30 EDT Oct 31 and 23:30 EST Nov 1 are different days; 01:30 twice on Nov 1 is one day.
  assert.equal(entryDay({ createdAt: Date.parse("2026-11-01T03:30:00Z") }), "2026-10-31");
  assert.equal(entryDay({ createdAt: Date.parse("2026-11-01T05:30:00Z") }), "2026-11-01");
  assert.equal(entryDay({ createdAt: Date.parse("2026-11-01T06:30:00Z") }), "2026-11-01");
  assert.equal(entryDay({ createdAt: Date.parse("2026-11-02T04:30:00Z") }), "2026-11-01");
});

test("the longest streak can be one in the past, with its date range; ties go to the most recent", () => {
  const past = ["2026-10-01", "2026-10-02", "2026-10-03", "2026-10-04", "2026-11-10", "2026-12-08", "2026-12-09"].map((day) => on(day));
  const s = streakSummary(past, noon("2026-12-09"));
  assert.deepEqual(s.longest, { start: "2026-10-01", end: "2026-10-04", length: 4 });
  assert.equal(s.current.length, 2);
  const tie = streakSummary([on("2026-10-01"), on("2026-10-02"), on("2026-11-01"), on("2026-11-02")], noon("2026-12-09"));
  assert.equal(tie.longest.start, "2026-11-01");
});

test("entries dated in the future are ignored", () => {
  const s = streakSummary([on("2026-12-10")], noon("2026-12-09"));
  assert.equal(s.current, null);
  assert.equal(s.total, 0);
});

test("recent grid: Monday-first weeks ending with this week, future days marked", () => {
  const s = streakSummary([on("2026-12-07"), on("2026-12-09")], noon("2026-12-09")); // a Wednesday
  assert.equal(s.recent[0].day, "2026-11-16"); // a Monday, three weeks before this week's Monday
  assert.equal(s.recent[21].day, "2026-12-07");
  assert.equal(s.recent[21].count, 1);
  assert.equal(s.recent[22].count, 0);
  assert.equal(s.recent[23].count, 1);
  assert.deepEqual(s.recent.filter((cell) => cell.future).map((cell) => cell.day), ["2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13"]);
});

test("entriesInRange returns what a streak is based on, newest first", () => {
  const list = [on("2026-12-07"), on("2026-12-08"), on("2026-12-08"), on("2026-12-02")];
  const got = entriesInRange(list, "2026-12-07", "2026-12-08");
  assert.equal(got.length, 3);
  assert.ok(got.every((entry) => entry.day >= "2026-12-07"));
  assert.ok(got[0].createdAt >= got[1].createdAt);
});

test("an entry at 11:30pm yesterday, checked at 12:30am today, is yesterday's and keeps the streak pending", () => {
  // 23:30 EST Dec 8 is 04:30Z Dec 9; 00:30 EST Dec 9 is 05:30Z.
  const late = { id: "late", createdAt: Date.parse("2026-12-09T04:30:00Z") };
  const s = streakSummary([late], Date.parse("2026-12-09T05:30:00Z"));
  assert.equal(entryDay(late), "2026-12-08");
  assert.equal(s.today, "2026-12-09");
  assert.equal(s.todayPending, true);
  assert.deepEqual(s.current, { start: "2026-12-08", end: "2026-12-08", length: 1 });
});

test("the longest streak can also be the current one", () => {
  const s = streakSummary([on("2026-12-07"), on("2026-12-08"), on("2026-12-09"), on("2026-11-01")], noon("2026-12-09"));
  assert.deepEqual(s.current, { start: "2026-12-07", end: "2026-12-09", length: 3 });
  assert.deepEqual(s.longest, s.current);
});
