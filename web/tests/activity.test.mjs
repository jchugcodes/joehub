import assert from "node:assert/strict";
import test from "node:test";
import {
  earlierEnd,
  filterRows,
  filtersOn,
  groupByDay,
  inBucket,
  isUnsorted,
  laterEnd,
  matchesQuery,
  rowAmount,
  rowSpend,
  sortFan,
  spendOf,
  weekBars,
  windowDates,
  windowEnd,
  windowLabel,
  windowRows,
  windowWeeks,
} from "../lib/activity.mjs";
import { REVIEW_DAYS, addDays, detroitYmd, reviewQueue, SEED_CATEGORIES, SEED_TRANSACTIONS, transactionsForWeek } from "../lib/finance.mjs";

// Fictional rows only.
const row = (id, date, amountCents, extra = {}) => ({ id, payee: `Example ${id}`, amountCents, date, type: amountCents > 0 ? "income" : "expense", category: amountCents > 0 ? null : "groceries", source: "manual", ...extra });

test("the window is seven Detroit days ending today, and an old week link shows that week", () => {
  assert.deepEqual(windowDates("2026-11-12"), ["2026-11-06", "2026-11-07", "2026-11-08", "2026-11-09", "2026-11-10", "2026-11-11", "2026-11-12"]);
  assert.equal(windowEnd({ today: "2026-11-12" }), "2026-11-12");
  // A past week ends on its Sunday; this week ends today; a day after today is pulled back to today.
  assert.equal(windowEnd({ today: "2026-11-12", week: "2026-11-02" }), "2026-11-08");
  assert.equal(windowEnd({ today: "2026-11-12", week: "2026-11-11" }), "2026-11-12");
  assert.equal(windowEnd({ today: "2026-11-12", end: "2026-11-30" }), "2026-11-12");
  assert.equal(windowEnd({ today: "2026-11-12", end: "2026-11-01", week: "2026-11-09" }), "2026-11-01");
  assert.equal(windowEnd({ today: "2026-11-12", end: "2026-02-30" }), "2026-11-12");
  assert.equal(windowEnd({ today: "" }), "");
  // Thursday reaches back into last week; a Sunday window is one week.
  assert.deepEqual(windowWeeks("2026-11-12"), ["2026-11-09", "2026-11-02"]);
  assert.deepEqual(windowWeeks("2026-11-15"), ["2026-11-09"]);
  // Across a month and a year.
  assert.deepEqual(windowDates("2027-01-02").slice(0, 2), ["2026-12-27", "2026-12-28"]);
  assert.equal(earlierEnd("2026-11-12"), "2026-11-05");
  assert.equal(laterEnd("2026-11-05", "2026-11-12"), "");
  assert.equal(laterEnd("2026-10-29", "2026-11-12"), "2026-11-05");
  assert.equal(windowLabel("2026-11-12", "2026-11-12"), "Last 7 days");
  assert.equal(windowLabel("2026-11-05", "2026-11-12"), "Oct 30 – Nov 5");
});

test("today is the Detroit day: 11:30pm in Detroit is still that day, though UTC has moved on", () => {
  const late = Date.parse("2026-11-13T04:30:00Z"); // Nov 12, 11:30pm in Detroit (EST)
  assert.equal(detroitYmd(late), "2026-11-12");
  assert.equal(windowEnd({ today: detroitYmd(late) }), "2026-11-12");
  // A row dated the Detroit day lands on the last bar, not the next one.
  const { bars } = weekBars([row("a", "2026-11-12", -500)], windowEnd({ today: detroitYmd(late) }));
  assert.equal(bars[6].date, "2026-11-12");
  assert.equal(bars[6].cents, 500);
  // Summer time too: 1am UTC on Jul 1 is still Jun 30 in Detroit.
  assert.equal(detroitYmd(Date.parse("2026-07-01T01:00:00Z")), "2026-06-30");
});

test("week pages merge into one window: each row once, only its days, newest first", () => {
  const pages = [
    { rows: [row("a", "2026-11-12", -100), row("b", "2026-11-09", -200)] },
    { rows: [row("c", "2026-11-08", -300), row("d", "2026-11-05", -400), row("b", "2026-11-09", -200)] },
  ];
  assert.deepEqual(windowRows(pages, "2026-11-12").map((item) => item.id), ["a", "b", "c"]);
});

test("the bars add up to the total, and the total matches the list with nothing filtered", () => {
  const rows = [
    row("a", "2026-11-12", -1050),
    row("b", "2026-11-12", -1050),
    row("pay", "2026-11-11", 250000, { type: "income" }),
    row("x", "2026-11-11", -9900, { excluded: true }),
    row("h", "2026-11-10", -700, { category: "fun" }),
    row("r", "2026-11-10", 300, { type: "refund", category: "groceries" }),
    row("t", "2026-11-09", -5000, { type: "transfer", category: null }),
    row("old", "2026-11-01", -999),
  ];
  const hidden = new Set(["fun"]);
  const chart = weekBars(rows, "2026-11-12", hidden);
  assert.equal(chart.bars.length, 7);
  assert.equal(chart.totalCents, chart.bars.reduce((sum, bar) => sum + bar.cents, 0));
  // Spending only: income, transfers, excluded rows and hidden buckets add nothing; a refund takes away.
  assert.equal(chart.totalCents, 2100 - 300);
  assert.equal(chart.bars[6].cents, 2100);
  assert.equal(chart.bars[5].cents, 0);
  assert.equal(chart.bars[4].cents, -300);
  assert.equal(chart.bars[6].last, true);
  assert.equal(chart.bars[6].day, "Thu");
  assert.equal(chart.bars[6].share, 1);
  assert.equal(chart.bars[4].share, 0);
  // The list's day totals, with nothing filtered, are the bars.
  const inWindow = windowRows([{ rows }], "2026-11-12");
  for (const group of groupByDay(inWindow, hidden)) {
    assert.equal(group.spentCents, chart.bars.find((bar) => bar.date === group.date).cents, group.date);
  }
  assert.equal(spendOf(inWindow, hidden), chart.totalCents);
});

test("the seed ledger: two week pages make a window whose bars match the rows", () => {
  const now = Date.parse("2026-11-12T12:00:00-05:00");
  const first = transactionsForWeek(SEED_TRANSACTIONS, now, "", "", SEED_CATEGORIES).body;
  const end = windowEnd({ today: first.today });
  const pages = windowWeeks(end).map((week) => transactionsForWeek(SEED_TRANSACTIONS, now, week, "", SEED_CATEGORIES).body);
  const rows = windowRows(pages, end);
  assert.ok(rows.length > 0);
  assert.ok(rows.every((item) => item.date >= "2026-11-06" && item.date <= "2026-11-12"));
  const hidden = new Set(first.hidden);
  const chart = weekBars(rows, end, hidden);
  assert.ok(chart.totalCents > 0);
  assert.equal(chart.totalCents, spendOf(rows, hidden));
  assert.equal(chart.totalCents, groupByDay(rows, hidden).reduce((sum, group) => sum + group.spentCents, 0));
});

test("bar labels are each day's own whole dollars; the figure is the cents total rounded", () => {
  const chart = weekBars([row("a", "2026-11-11", -20037), row("b", "2026-11-12", -2800), row("c", "2026-11-10", -25725)], "2026-11-12");
  assert.deepEqual(chart.bars.slice(4).map((bar) => bar.dollars), [257, 200, 28]);
  assert.equal(chart.totalCents, 48562);
  assert.equal(chart.totalDollars, 486);
  // Labels can differ from the figure by rounding, never by more than half a dollar a bar.
  assert.ok(Math.abs(chart.bars.reduce((sum, bar) => sum + bar.dollars, 0) - chart.totalCents / 100) <= 3.5);
});

test("cents: amounts read with cents, money in with a plus; spend is whole cents", () => {
  assert.equal(rowAmount({ amountCents: -3240 }), "$32.40");
  assert.equal(rowAmount({ amountCents: 250000 }), "+$2,500.00");
  assert.equal(rowAmount({ amountCents: -5 }), "$0.05");
  assert.equal(rowSpend({ amountCents: -1999, type: "expense", category: "groceries" }), 1999);
  assert.equal(rowSpend({ amountCents: 1999, type: "refund", category: "groceries" }), -1999);
  assert.equal(rowSpend({ amountCents: -1999, type: "expense", category: "groceries", excluded: true }), 0);
  assert.equal(rowSpend({ amountCents: -1999, type: "expense", category: "fun" }, ["fun"]), 0);
  // 0.1 + 0.2 never shows up: sums stay in integer cents.
  assert.equal(spendOf([row("a", "2026-11-12", -10), row("b", "2026-11-12", -20)]), 30);
});

test("filters combine: day, bucket and search words; any one on is a filter", () => {
  const rows = [
    row("a", "2026-11-12", -1200, { payee: "Corner Market", category: "groceries", tags: ["weekly"] }),
    row("b", "2026-11-12", -800, { payee: "Noodle Example", category: "dining-out", note: "lunch" }),
    row("c", "2026-11-11", -500, { payee: "Corner Cafe", category: "dining-out" }),
    row("d", "2026-11-11", -300, { payee: "Mystery Shop", category: null }),
    row("e", "2026-11-11", 9000, { payee: "Payroll Example", type: "income" }),
  ];
  const ids = (filters) => filterRows(rows, filters).map((item) => item.id).join(",");
  assert.equal(ids({}), "a,b,c,d,e");
  assert.equal(ids({ day: "2026-11-12" }), "a,b");
  assert.equal(ids({ bucket: "dining-out" }), "b,c");
  assert.equal(ids({ day: "2026-11-11", bucket: "dining-out" }), "c");
  assert.equal(ids({ q: "corner" }), "a,c");
  assert.equal(ids({ q: "CORNER  cafe" }), "c");
  assert.equal(ids({ q: "weekly" }), "a");
  assert.equal(ids({ q: "lunch", bucket: "dining-out", day: "2026-11-12" }), "b");
  assert.equal(ids({ q: "12.00" }), "a");
  assert.equal(ids({ bucket: "uncategorized" }), "d");
  assert.equal(ids({ day: "2026-11-10" }), "");
  // Income takes no bucket.
  assert.equal(inBucket(rows[4], "groceries"), false);
  assert.equal(matchesQuery(rows[0], "   "), true);
  assert.equal(filtersOn({}), false);
  assert.equal(filtersOn({ q: "  " }), false);
  assert.equal(filtersOn({ day: "2026-11-12" }), true);
  assert.equal(filtersOn({ bucket: "fun" }), true);
});

test("days group newest first; a day's total leaves out income and excluded rows, and counts the unsorted", () => {
  const rows = [
    row("a", "2026-11-11", -1200, { source: "ledger" }),
    row("b", "2026-11-12", -800, { source: "ledger", reviewed: true }),
    row("c", "2026-11-12", -500, { excluded: true }),
    row("d", "2026-11-12", 9000, { type: "income" }),
    row("e", "2026-11-11", 200, { type: "refund", category: "groceries", source: "ledger" }),
  ];
  const groups = groupByDay(rows, new Set(), "2026-11-15");
  assert.deepEqual(groups.map((group) => group.date), ["2026-11-12", "2026-11-11"]);
  assert.deepEqual(groups.map((group) => group.rows.map((item) => item.id).join(",")), ["b,c,d", "a,e"]);
  assert.equal(groups[0].spentCents, 800);
  assert.equal(groups[0].inCents, 9000);
  assert.equal(groups[1].spentCents, 1000);
  assert.equal(groups[0].unsorted, 0);
  assert.equal(groups[1].unsorted, 2);
});

test("unsorted uses the sort deck's window: the last REVIEW_DAYS days up to today", () => {
  const today = "2026-11-15";
  const edge = addDays(today, -REVIEW_DAYS);
  assert.equal(isUnsorted({ source: "ledger", date: today }, today), true);
  assert.equal(isUnsorted({ source: "ledger", date: edge }, today), true);
  assert.equal(isUnsorted({ source: "ledger", date: addDays(edge, -1) }, today), false);
  assert.equal(isUnsorted({ source: "ledger", date: addDays(today, 1) }, today), false);
  // Exactly what the deck queues: a row is unsorted here when, and only when, the deck would show it.
  const rows = [today, edge, addDays(edge, -1), addDays(today, 1), "2026-11-01"].map((date, at) => ({ id: `q${at}`, date, payee: "Corner Cafe", amountCents: -100, type: "expense", source: "ledger", category: "fun" }));
  const now = Date.parse(`${today}T17:00:00Z`);
  const queued = new Set(reviewQueue(rows, now).body.rows.map((item) => item.id));
  for (const item of rows) assert.equal(isUnsorted(item, today), queued.has(item.id), item.date);
  assert.equal(groupByDay(rows, new Set(), today).reduce((sum, group) => sum + group.unsorted, 0), queued.size);
});

test("unsorted is a Ledger row not yet reviewed; the Sort card fans the first two guesses", () => {
  const today = "2026-11-15";
  assert.equal(isUnsorted({ source: "ledger", date: "2026-11-12" }, today), true);
  assert.equal(isUnsorted({ source: "ledger", date: "2026-11-12", reviewed: true }, today), false);
  assert.equal(isUnsorted({ source: "manual", date: "2026-11-12" }, today), false);
  assert.equal(isUnsorted({ source: "ledger", date: "2026-11-12" }), false);

  assert.deepEqual(sortFan([{ id: "a", type: "expense", guess: "dining-out", category: "groceries" }, { id: "b", type: "income" }, { id: "c", type: "expense", category: "fun" }]), ["dining-out", "income"]);
  assert.deepEqual(sortFan([{ id: "a", type: "expense", category: null }]), ["uncategorized"]);
  assert.deepEqual(sortFan(null), []);
});
