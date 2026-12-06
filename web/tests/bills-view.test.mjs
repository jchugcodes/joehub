import assert from "node:assert/strict";
import test from "node:test";
import { billsSnapshot } from "../lib/bills.mjs";
import { billLine, billSection, billsView, monthlyCents, nextAutopay, nextLine } from "../lib/bills-view.mjs";
import { billsRowSummary } from "../lib/overview-rows.mjs";

// Fictional bills only. Weeks run Monday–Sunday in America/Detroit.
const ACCOUNTS = [{ id: "acct-x", type: "checking", name: "Example checking", balanceCents: 0 }];

function bill(id, dueDate, amountCents, extra = {}) {
  return { id: `bill-${id}`, name: `${id} (example)`, amountCents, dueDate, recurrence: "monthly", category: null, accountId: "acct-x", paid: false, paidOn: null, ...extra };
}

function screen(bills, nowIso) {
  const snapshot = billsSnapshot(bills, [], ACCOUNTS, Date.parse(nowIso));
  return { snapshot, view: billsView(snapshot.bills, snapshot.today) };
}

const ids = (view, section) => (view.sections.find((item) => item.name === section)?.rows || []).map((row) => row.bill.id);
const totals = (view) => Object.fromEntries(view.sections.map((section) => [section.name, section.totalCents]));
const nextOf = (view, id) => view.sections.flatMap((section) => section.rows).find((row) => row.bill.id === id)?.next;

test("the monthly total: monthly as is, weekly × 52 / 12, yearly / 12, rounded once", () => {
  assert.equal(monthlyCents([bill("m", "2026-11-01", 10_000)]), 10_000);
  assert.equal(monthlyCents([bill("w", "2026-11-01", 1_200, { recurrence: "weekly" })]), 5_200);
  assert.equal(monthlyCents([bill("y", "2026-11-01", 12_000, { recurrence: "yearly" })]), 1_000);
  // $40 a week is $173.33 a month; $99 a year is $8.25. Summed before rounding: 10,000 + 17,333.33 + 825 = 28,158.33.
  assert.equal(
    monthlyCents([bill("m", "2026-11-01", 10_000), bill("w", "2026-11-01", 4_000, { recurrence: "weekly" }), bill("y", "2026-11-01", 9_900, { recurrence: "yearly" })]),
    28_158,
  );
  // Paid or not, every bill counts; a bill with no amount counts as zero.
  assert.equal(monthlyCents([bill("p", "2026-11-01", 5_000, { paid: true }), bill("n", "2026-11-01", null)]), 5_000);
  assert.equal(monthlyCents(undefined), 0);
});

test("next autopay: a future date stays, a past one rolls forward, so nothing is ever overdue", () => {
  const today = "2026-11-11";
  assert.equal(nextAutopay(bill("a", "2026-11-11", 1), today), "2026-11-11", "due today is today");
  assert.equal(nextAutopay(bill("a", "2026-11-20", 1), today), "2026-11-20");
  // Monthly, two days past: next month. Long past: still the next one on or after today.
  assert.equal(nextAutopay(bill("a", "2026-11-09", 1), today), "2026-12-09");
  assert.equal(nextAutopay(bill("a", "2025-03-15", 1), today), "2026-11-15");
  // Weekly: whole weeks from the stored date.
  assert.equal(nextAutopay(bill("w", "2026-11-04", 1, { recurrence: "weekly" }), today), "2026-11-11");
  assert.equal(nextAutopay(bill("w", "2026-10-30", 1, { recurrence: "weekly" }), today), "2026-11-13");
  // Yearly: the same day next year once this year's has passed.
  assert.equal(nextAutopay(bill("y", "2026-01-15", 1, { recurrence: "yearly" }), today), "2027-01-15");
  assert.equal(nextAutopay(bill("y", "2024-12-01", 1, { recurrence: "yearly" }), today), "2026-12-01");
  // A paid flag changes nothing on screen: the date decides.
  assert.equal(nextAutopay(bill("p", "2026-11-09", 1, { paid: true }), today), "2026-12-09");
});

test("next autopay at month end: the 31st lands on the last day of a short month and returns to the 31st", () => {
  const jan31 = bill("e", "2026-01-31", 1);
  assert.equal(nextAutopay(jan31, "2026-02-01"), "2026-02-28");
  assert.equal(nextAutopay(jan31, "2026-03-01"), "2026-03-31");
  assert.equal(nextAutopay(jan31, "2026-04-15"), "2026-04-30");
  assert.equal(nextAutopay(jan31, "2026-11-30"), "2026-11-30");
  assert.equal(nextAutopay(jan31, "2026-12-01"), "2026-12-31");
  assert.equal(nextAutopay(bill("l", "2024-02-29", 1, { recurrence: "yearly" }), "2026-03-01"), "2027-02-28");
});

// Wednesday Nov 11, 2026: the week is Mon Nov 9 – Sun Nov 15.
const MID_MONTH = [
  bill("past", "2026-11-09", 1_000),
  bill("today", "2026-11-11", 2_000),
  bill("sunday", "2026-11-15", 3_000),
  bill("monday", "2026-11-16", 4_000),
  bill("month-end", "2026-11-30", 5_000),
  bill("next-month", "2026-12-01", 6_000),
  bill("far", "2027-01-15", 9_900, { recurrence: "yearly" }),
  bill("weekly", "2026-11-06", 4_000, { recurrence: "weekly" }),
];

test("groups split at the end of the week, the end of the month and the end of next month", () => {
  const { view } = screen(MID_MONTH, "2026-11-11T17:00:00Z");
  assert.deepEqual(view.sections.map((section) => section.name), ["This week", "Later this month", "Next month", "Later"]);
  assert.deepEqual(ids(view, "This week"), ["bill-today", "bill-weekly", "bill-sunday"]);
  assert.deepEqual(ids(view, "Later this month"), ["bill-monday", "bill-month-end"]);
  assert.deepEqual(ids(view, "Next month"), ["bill-next-month", "bill-past"]);
  assert.deepEqual(ids(view, "Later"), ["bill-far"]);
  assert.equal(nextOf(view, "bill-past"), "2026-12-09");
  assert.equal(nextOf(view, "bill-weekly"), "2026-11-13");
  // Each subtotal is its next charges, and every bill is in exactly one group.
  assert.deepEqual(totals(view), { "This week": 9_000, "Later this month": 9_000, "Next month": 7_000, Later: 9_900 });
  assert.equal(Object.values(totals(view)).reduce((sum, value) => sum + value, 0), MID_MONTH.reduce((sum, item) => sum + item.amountCents, 0));
  assert.equal(view.count, MID_MONTH.length);
});

test("the headline is the monthly total, its line the next autopay, and Overview's Bills row says the same", () => {
  const { snapshot, view } = screen(MID_MONTH, "2026-11-11T17:00:00Z");
  // Monthly: 1,000 + 2,000 + 3,000 + 4,000 + 5,000 + 6,000 = 21,000; weekly 4,000 × 52 / 12 = 17,333.33; yearly 825.
  assert.equal(view.monthlyCents, 39_158);
  assert.equal(nextLine(view, snapshot.today), "Next: today (example), Nov 11");
  const row = billsRowSummary(snapshot.bills, snapshot.today);
  assert.equal(row.monthlyCents, view.monthlyCents);
  assert.equal(row.note, "a month · next today (example), Nov 11");
  assert.deepEqual(billsRowSummary([], "2026-11-11"), { monthlyCents: 0, count: 0, note: "No recurring bills" });
});

test("a week that runs into next month: those days are this week", () => {
  // Monday Nov 30, 2026: the week is Nov 30 – Sun Dec 6.
  const bills = [bill("today", "2026-11-30", 1_000), bill("sunday", "2026-12-06", 2_000), bill("after", "2026-12-07", 3_000), bill("jan", "2027-01-04", 4_000)];
  const { view } = screen(bills, "2026-11-30T17:00:00Z");
  assert.deepEqual(ids(view, "This week"), ["bill-today", "bill-sunday"]);
  assert.deepEqual(ids(view, "Next month"), ["bill-after"]);
  assert.deepEqual(ids(view, "Later"), ["bill-jan"]);
  assert.equal(billSection("2026-12-31", "2026-11-30"), "Next month");
});

test("late Sunday night in Detroit is still Sunday", () => {
  // 11:30pm Sunday Nov 15 in Detroit is 04:30 UTC Monday; the Sunday bill autopays today, this week.
  const { view } = screen([bill("sunday", "2026-11-15", 1_000), bill("monday", "2026-11-16", 2_000)], "2026-11-16T04:30:00Z");
  assert.deepEqual(ids(view, "This week"), ["bill-sunday"]);
  assert.deepEqual(ids(view, "Later this month"), ["bill-monday"]);
});

test("each row's muted line: next autopay, cadence, then the bucket or else the account", () => {
  const { snapshot, view } = screen(MID_MONTH, "2026-11-11T17:00:00Z");
  const row = (id) => view.sections.flatMap((section) => section.rows).find((item) => item.bill.id === id);
  assert.equal(billLine(row("bill-past").bill, row("bill-past").next, snapshot.today, "Utilities"), "Autopays Dec 9 · Monthly · Utilities");
  assert.equal(billLine(row("bill-weekly").bill, row("bill-weekly").next, snapshot.today, "Uncategorized"), "Autopays Nov 13 · Weekly · Example checking");
  assert.equal(billLine(row("bill-far").bill, row("bill-far").next, snapshot.today, ""), "Autopays Jan 15, 2027 · Yearly · Example checking");
  assert.equal(nextLine(billsView([], "2026-11-11"), "2026-11-11"), "No recurring bills");
});
