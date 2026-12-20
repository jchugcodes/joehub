import assert from "node:assert/strict";
import test from "node:test";
import { createJobDeck, deckFinish, deckProgress, deckQueue, decisionPatch, recordDecision, restoreEntry, undoDecision, undoPatch } from "../lib/job-deck.mjs";
import { funnelBars, inboxWaiting, jobsHero, jobsInStage, stageTicks } from "../lib/jobs-view.mjs";
import { levelMix, writingGrid } from "../lib/journal-view.mjs";

// JJ: Jobs and Journal in the new system. Fictional companies and entries only.
// Thu, Dec 17 2026, 14:00 in Detroit (EST, UTC-5).
const NOW = Date.parse("2026-12-17T14:00:00-05:00");
const TODAY = "2026-12-17";
const job = (id, extra = {}) => ({ id, company: `${id} Co (example)`, title: "Analyst (example)", stage: "saved", outcome: null, ...extra });

test("stage ticks: one per stage, filled through the job's own, and the tone follows the outcome", () => {
  assert.deepEqual(stageTicks(job("a")), { filled: 1, total: 4, tone: "open", label: "Saved, stage 1 of 4" });
  assert.deepEqual(stageTicks(job("b", { stage: "applied" })).filled, 2);
  assert.deepEqual(stageTicks(job("c", { stage: "interviewing" })).filled, 3);
  assert.deepEqual(stageTicks(job("d", { stage: "offer", outcome: "accepted" })), { filled: 4, total: 4, tone: "won", label: "Offer, stage 4 of 4" });
  assert.equal(stageTicks(job("e", { stage: "applied", outcome: "rejected" })).tone, "closed");
  assert.equal(stageTicks(job("f", { stage: "applied", outcome: "withdrawn" })).filled, 2, "a closed job keeps where it stopped");
  assert.equal(stageTicks(job("g", { stage: "mystery" })).filled, 1, "an unknown stage counts as the first");
  assert.equal(stageTicks(null).filled, 1);
});

test("pipeline bars: counts per stage scaled to the busiest, found roles left out, a stub for empty stages", () => {
  const jobs = [job("a"), job("b"), job("c", { stage: "applied" }), job("d", { stage: "applied" }), job("e", { stage: "applied" }), job("f", { stage: "applied", source: { role: "role-finder", name: "Scout" } })];
  const bars = funnelBars(jobs);
  assert.deepEqual(bars.map((bar) => [bar.stage, bar.count]), [["saved", 2], ["applied", 3], ["interviewing", 0], ["offer", 0]]);
  assert.equal(bars[1].px, 64);
  assert.equal(bars[0].px, 43);
  assert.equal(bars[2].px, 4);
  assert.deepEqual(funnelBars([]).map((bar) => bar.px), [4, 4, 4, 4]);
  assert.deepEqual(jobsInStage(jobs, "applied").map((item) => item.id), ["c", "d", "e", "f"]);
  assert.equal(jobsInStage(jobs, "").length, 6);
});

test("the Scout card counts To review only: no decision, no live snooze, found or blocked", () => {
  const jobs = [
    job("found", { source: { role: "role-finder", name: "Scout" } }),
    job("decided", { source: { role: "role-finder", name: "Scout" }, review: "save" }),
    job("asleep", { source: { role: "role-finder", name: "Scout" }, snoozeUntil: "2026-12-20" }),
    job("woke", { source: { role: "role-finder", name: "Scout" }, snoozeUntil: "2026-12-17" }),
    job("blocked", { blockers: ["Needs a portfolio link"] }),
    job("plain"),
  ];
  assert.equal(inboxWaiting(jobs, TODAY), 3);
  assert.equal(inboxWaiting(null, TODAY), 0);
});

test("next interview: the soonest still ahead on an open pipeline job (today.mjs's rule)", () => {
  const jobs = [
    job("past", { interviewAt: "2026-12-16T09:00" }),
    job("earlier-today", { interviewAt: "2026-12-17T09:00" }),
    job("closed", { interviewAt: "2026-12-18", outcome: "rejected" }),
    job("found", { interviewAt: "2026-12-18", source: { role: "role-finder", name: "Scout" } }),
    job("later", { interviewAt: "2026-12-21T10:00", stage: "interviewing" }),
    job("soon", { interviewAt: "2026-12-18T15:30", stage: "interviewing" }),
  ];
  const hero = jobsHero(jobs, NOW);
  assert.equal(hero.next.id, "soon");
  assert.equal(hero.next.label, "Tomorrow, 15:30");
  assert.equal(hero.open, 4, "found roles and closed jobs are not open pipeline jobs");
  assert.equal(jobsHero([job("a")], NOW).next, null);
});

test("deck: the queue is To review, right saves, left passes, and Undo puts each back", () => {
  const jobs = [
    job("r1", { source: { role: "role-finder", name: "Scout" } }),
    job("r2", { source: { role: "role-finder", name: "Scout" }, review: "new" }),
    job("r3", { source: { role: "role-finder", name: "Scout" }, review: "pass" }),
    job("b1", { blockers: ["Needs references"] }),
  ];
  assert.deepEqual(deckQueue(jobs, TODAY).map((item) => item.id), ["r1", "r2", "b1"]);

  let deck = createJobDeck(NOW);
  const right = recordDecision(deck, jobs[0], "save", { at: NOW + 1 });
  assert.deepEqual(right.patch, { op: "review", status: "save" });
  deck = right.deck;
  const left = recordDecision(deck, jobs[1], "pass", { at: NOW + 2 });
  assert.deepEqual(left.patch, { op: "review", status: "pass" });
  deck = left.deck;
  const later = recordDecision(deck, jobs[3], "snooze", { until: "2026-12-20", at: NOW + 3 });
  assert.deepEqual(later.patch, { op: "snooze", until: "2026-12-20" });
  deck = later.deck;
  assert.deepEqual(deckProgress(deck, 0), { done: 3, left: 0, total: 3, saved: 1, passed: 1, interested: 0, snoozed: 1 });
  assert.deepEqual(deckFinish(deckProgress(deck, 0)), { title: "1 saved.", body: "1 passed, 1 snoozed. Nothing was applied or sent." });

  // Undo goes newest first: the snooze is woken, then the pass goes back to new.
  const one = undoDecision(deck);
  assert.deepEqual(one.patch, { op: "snooze", until: null });
  assert.equal(one.entry.id, "b1");
  const two = undoDecision(one.deck);
  assert.deepEqual(two.patch, { op: "review", status: "new" });
  assert.equal(two.entry.id, "r2");
  assert.deepEqual(deckProgress(two.deck, 2), { done: 1, left: 2, total: 3, saved: 1, passed: 0, interested: 0, snoozed: 0 });
  // An undo that did not save is put back.
  assert.equal(restoreEntry(two.deck, two.entry).log.length, 2);
  const three = undoDecision(two.deck);
  assert.deepEqual(three.patch, { op: "review", status: "new" });
  assert.equal(undoDecision(three.deck), null);
  assert.equal(undoDecision(null), null);
});

test("deck: Undo restores the review a job had before, and decisions are notes only", () => {
  const saved = job("s", { source: { role: "role-finder", name: "Scout" }, review: "interested" });
  const { entry } = recordDecision(createJobDeck(), saved, "pass");
  assert.deepEqual(undoPatch(entry), { op: "review", status: "interested" });
  assert.deepEqual(decisionPatch("interested"), { op: "review", status: "interested" });
  assert.throws(() => decisionPatch("apply"), /unknown deck action/);
  assert.deepEqual(deckFinish(deckProgress({ log: [{ action: "interested" }] }, 0)), { title: "1 saved.", body: "1 interested. Nothing was applied or sent." });
  assert.deepEqual(deckFinish(deckProgress(createJobDeck(), 0)), { title: "All reviewed.", body: "Nothing was applied or sent." });
});

test("writing grid: the last 28 Detroit days, today last, darker as more is written", () => {
  const at = (iso) => Date.parse(iso);
  const entries = [
    { id: "1", text: "x".repeat(400), createdAt: at("2026-12-17T08:00:00-05:00"), day: "2026-12-17" },
    { id: "2", text: "x".repeat(100), createdAt: at("2026-12-16T21:00:00-05:00"), day: "2026-12-16" },
    { id: "3", text: "x".repeat(100), createdAt: at("2026-12-16T22:00:00-05:00"), day: "2026-12-16" },
    { id: "4", text: "tiny", createdAt: at("2026-11-20T09:00:00-05:00"), day: "2026-11-20" },
    // 11pm in Detroit on Nov 19 is already Nov 20 in UTC; with no stored day it is still Detroit's Nov 19, outside the window.
    { id: "5", text: "late night (example)", createdAt: at("2026-11-19T23:30:00-05:00") },
    { id: "6", text: "too old", day: "2026-11-01", createdAt: 0 },
    { id: "7", text: "future", day: "2026-12-18", createdAt: 0 },
  ];
  const grid = writingGrid(entries, NOW);
  assert.equal(grid.cells.length, 28);
  assert.equal(grid.first, "2026-11-20");
  assert.equal(grid.cells[0].day, "2026-11-20");
  assert.equal(grid.cells[27].day, TODAY);
  assert.equal(grid.cells[27].today, true);
  assert.equal(grid.written, 3);
  const by = Object.fromEntries(grid.cells.map((cell) => [cell.day, cell]));
  assert.deepEqual([by["2026-12-17"].level, by["2026-12-17"].count], [4, 1]);
  assert.deepEqual([by["2026-12-16"].level, by["2026-12-16"].count, by["2026-12-16"].chars], [2, 2, 200]);
  assert.equal(by["2026-11-20"].level, 1, "a short day still shows");
  assert.equal(by["2026-12-01"].level, 0);
  assert.deepEqual(writingGrid([], NOW).cells.map((cell) => cell.level), Array(28).fill(0));
  assert.deepEqual([0, 1, 2, 3, 4].map(levelMix), [0, 22, 48, 74, 100]);
});

test("writing grid: a late-evening entry belongs to its Detroit day across midnight UTC and DST", () => {
  // Sun, Mar 8 2026 is the DST change; 23:30 EDT on Mar 8 is 03:30 UTC on Mar 9.
  const now = Date.parse("2026-03-09T12:00:00-04:00");
  const grid = writingGrid([{ id: "a", text: "Clocks moved (example)", createdAt: Date.parse("2026-03-08T23:30:00-04:00") }], now);
  const by = Object.fromEntries(grid.cells.map((cell) => [cell.day, cell.count]));
  assert.equal(by["2026-03-08"], 1);
  assert.equal(by["2026-03-09"], 0);
  assert.equal(grid.cells.length, 28);
  assert.equal(grid.first, "2026-02-10");
});
