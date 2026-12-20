import assert from "node:assert/strict";
import test from "node:test";
import { byCreated, daysBetween, defaultOrder, dueGroups, dueText, isLate, lateFirst } from "../lib/tasks-view.mjs";

// TG2 Tasks. Fictional tasks only. "Today" is Thu, Dec 17 2026 in Detroit.
const TODAY = "2026-12-17";

const TASKS = [
  { id: "a", title: "Water the ferns", status: "To do", createdAt: 100 },
  { id: "b", title: "Return the library book", status: "To do", createdAt: 500, dueDate: "2026-12-15" },
  { id: "c", title: "Renew the sample permit", status: "Doing", createdAt: 200, dueDate: "2026-12-10" },
  { id: "d", title: "Fix the bike light", status: "Blocked", createdAt: 300, dueDate: TODAY },
  { id: "e", title: "Clean the bike chain", status: "To do", createdAt: 400, dueDate: "2026-12-19" },
  { id: "f", title: "Book the sample cleaning", status: "To do", createdAt: 600, dueDate: "2026-12-18" },
  { id: "g", title: "Already finished", status: "Done", createdAt: 700, dueDate: "2026-12-01", completedAt: 1 },
  { id: "h", title: "Call the sample office", status: "To do", createdAt: 800 },
];

test("late means open and due before today; a finished task is never late", () => {
  assert.equal(isLate(TASKS[1], TODAY), true);
  assert.equal(isLate(TASKS[3], TODAY), false, "due today is not late");
  assert.equal(isLate(TASKS[4], TODAY), false);
  assert.equal(isLate(TASKS[0], TODAY), false, "no date is not late");
  assert.equal(isLate(TASKS[6], TODAY), false, "done is not late");
  assert.equal(isLate({ id: "x", status: "To do", dueDate: "not a date" }, TODAY), false);
});

test("the default view groups by due: Late (oldest first), Today, Coming up (soonest first), No date", () => {
  const groups = dueGroups(TASKS, TODAY);
  assert.deepEqual(
    groups.map((group) => [group.label, group.items.map((task) => task.id)]),
    [
      ["Late", ["c", "b"]],
      ["Today", ["d"]],
      ["Coming up", ["f", "e"]],
      ["No date", ["h", "a"]],
    ],
  );
  assert.deepEqual(defaultOrder(TASKS, TODAY).map((task) => task.id), ["c", "b", "d", "f", "e", "h", "a"]);
});

test("oldest first flips the made-order inside a group, never the late-first rule", () => {
  const groups = dueGroups(TASKS, TODAY, "oldest");
  assert.deepEqual(groups.at(-1).items.map((task) => task.id), ["a", "h"]);
  assert.deepEqual(groups[0].items.map((task) => task.id), ["c", "b"]);
});

test("empty groups are left out, and no tasks give no groups", () => {
  assert.deepEqual(dueGroups([], TODAY), []);
  assert.deepEqual(dueGroups(undefined, TODAY), []);
  assert.deepEqual(dueGroups([TASKS[0]], TODAY).map((group) => group.key), ["none"]);
});

test("late first puts late tasks on top, then the rest in the chosen order", () => {
  assert.deepEqual(lateFirst(TASKS, TODAY).map((task) => task.id), ["c", "b", "h", "g", "f", "e", "d", "a"]);
  assert.deepEqual(lateFirst(TASKS, TODAY, "oldest").map((task) => task.id), ["c", "b", "a", "d", "e", "f", "g", "h"]);
  assert.deepEqual(lateFirst([null, TASKS[0]], TODAY).map((task) => task.id), ["a"]);
});

test("ties in made-order fall back to id so the list never wobbles", () => {
  const same = [
    { id: "z", status: "To do", createdAt: 5 },
    { id: "y", status: "To do", createdAt: 5 },
  ];
  assert.deepEqual(same.slice().sort(byCreated("newest")).map((task) => task.id), ["y", "z"]);
  assert.deepEqual(same.slice().sort(byCreated("oldest")).map((task) => task.id), ["y", "z"]);
});

test("the when-line says how late, today, tomorrow, or the date", () => {
  assert.equal(dueText(TASKS[2], TODAY), "7 days late");
  assert.equal(dueText({ id: "x", status: "To do", dueDate: "2026-12-16" }, TODAY), "1 day late");
  assert.equal(dueText(TASKS[3], TODAY), "Today");
  assert.equal(dueText(TASKS[5], TODAY), "Tomorrow");
  assert.equal(dueText(TASKS[4], TODAY), "Dec 19");
  assert.equal(dueText(TASKS[0], TODAY), "");
  assert.equal(dueText(TASKS[6], TODAY), "Dec 1", "a finished task shows its date, not lateness");
});

test("days between calendar dates cross months, years and the DST change", () => {
  assert.equal(daysBetween("2026-12-31", "2027-01-02"), 2);
  assert.equal(daysBetween("2026-03-07", "2026-03-09"), 2);
  assert.equal(daysBetween("2026-11-30", "2026-12-01"), 1);
});
