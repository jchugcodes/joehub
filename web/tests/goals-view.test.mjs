import assert from "node:assert/strict";
import test from "node:test";
import { GOALS, goalMonthlyCents } from "../lib/finance.mjs";
import { goalDateShort, goalFigures, goalLine, goalPercent, goalsSummary, goalsView } from "../lib/goals-view.mjs";

// Fictional figures only.
const GOALS_IN = [
  { slug: "a", name: "Rainy day", savedCents: 50_050, targetCents: 100_000, monthlyCents: 12_525, note: "" },
  { slug: "b", name: "Bike", savedCents: 10_000, targetCents: 40_000, monthlyCents: 5_000, targetDate: "2027-03-15", note: "" },
  { slug: "c", name: "Trip", savedCents: 0, targetCents: 90_000, note: "", period: "yearly" },
  { slug: "d", name: "Old car", savedCents: 30_000, targetCents: 30_000, monthlyCents: 9_999, status: "inactive", note: "" },
  { slug: "e", name: "Boat", savedCents: 1_000, targetCents: 500_000, monthlyCents: 2_000, note: "Paused · later" },
];

test("the headline is the monthly total of the counted goals, and the rows' monthly amounts add up to it", () => {
  const view = goalsView(GOALS_IN);
  assert.deepEqual(view.active.map((goal) => goal.slug), ["a", "b", "c"]);
  assert.deepEqual(view.hidden.map((goal) => goal.slug), ["d", "e"]);
  assert.equal(view.count, 3);
  assert.equal(view.monthlyCents, 17_525);
  assert.equal(view.monthlyCents, goalMonthlyCents(GOALS_IN));
  const rows = view.active.reduce((sum, goal) => sum + (Number.isInteger(goal.monthlyCents) ? goal.monthlyCents : 0), 0);
  assert.equal(rows, view.monthlyCents);
  // Saved of target counts the same goals; hidden goals count nowhere.
  assert.equal(view.savedCents, 60_050);
  assert.equal(view.targetCents, 230_000);
  assert.equal(goalsSummary(view), "$600.50 saved of $2,300 · 3 goals");
});

test("the seed leads with $740 a month across four counted goals", () => {
  const view = goalsView(GOALS);
  assert.equal(view.monthlyCents, 74_000);
  assert.equal(view.count, 4);
  assert.equal(view.hidden.length, 1);
  assert.equal(goalsSummary(view), "$24,240 saved of $46,600 · 4 goals");
});

test("with no monthly amounts the summary is just the count, and no goals is an empty view", () => {
  const view = goalsView([{ slug: "x", name: "X", savedCents: 100, targetCents: 200, note: "" }]);
  assert.equal(view.monthlyCents, null);
  assert.equal(goalsSummary(view), "1 goal");
  const none = goalsView([]);
  assert.equal(none.count, 0);
  assert.equal(none.monthlyCents, null);
  assert.equal(none.savedCents, 0);
  assert.deepEqual(goalsView(null).active, []);
});

test("a row's line: percent, monthly, yearly, target date, and a status that is not active", () => {
  assert.equal(goalLine(GOALS_IN[0]), "50% · $125.25 a month");
  assert.equal(goalLine(GOALS_IN[1]), "25% · $50 a month · by Mar 2027");
  assert.equal(goalLine(GOALS_IN[2]), "0% · Yearly");
  assert.equal(goalLine(GOALS_IN[3]), "100% · $99.99 a month · Inactive");
  assert.equal(goalLine(GOALS_IN[4]), "0% · $20 a month · Paused");
  assert.equal(goalLine({ slug: "n", name: "N", savedCents: 0, targetCents: 100, monthlyCents: 0, status: "not_started", note: "" }), "0% · Not started");
});

test("percent comes from the cents, clamps to 0–100, and falls back to the stored value", () => {
  assert.equal(goalPercent({ savedCents: 1, targetCents: 3 }), 33);
  assert.equal(goalPercent({ savedCents: 500, targetCents: 100 }), 100);
  assert.equal(goalPercent({ value: 42 }), 42);
  assert.equal(goalPercent({ value: "x" }), 0);
  assert.equal(goalPercent({ savedCents: 10, targetCents: 0, value: 7 }), 7);
});

test("figures come from the cents, or the stored text when the cents are missing", () => {
  assert.deepEqual(goalFigures({ savedCents: 840_000, targetCents: 1_260_000 }), { saved: "$8,400", target: "$12,600" });
  assert.deepEqual(goalFigures({ amount: "$5", target: "$10" }), { saved: "$5", target: "$10" });
  assert.equal(goalDateShort("2027-08-01"), "Aug 2027");
  assert.equal(goalDateShort(""), "");
  assert.equal(goalDateShort("Aug 2027"), "");
});
