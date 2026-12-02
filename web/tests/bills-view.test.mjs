import assert from "node:assert/strict";
import test from "node:test";
import { billsSnapshot } from "../lib/bills.mjs";
import { billLine, billSection, billsDueLine, billsView } from "../lib/bills-view.mjs";
import { billsDueSummary } from "../lib/overview-rows.mjs";

// Fictional bills only. Weeks run Monday–Sunday in America/Detroit.
const ACCOUNTS = [{ id: "acct-x", type: "checking", name: "Example checking", balanceCents: 0 }];
const money = (cents) => `$${(cents / 100).toFixed(2)}`;

function bill(id, dueDate, amountCents, extra = {}) {
  return { id: `bill-${id}`, name: `${id} (example)`, amountCents, dueDate, recurrence: "monthly", category: null, accountId: "acct-x", paid: false, paidOn: null, ...extra };
}

function screen(bills, nowIso) {
  const snapshot = billsSnapshot(bills, [], ACCOUNTS, Date.parse(nowIso));
  return { snapshot, view: billsView(snapshot.bills, snapshot.today) };
}

const names = (view, section) => (view.sections.find((item) => item.name === section)?.bills || []).map((item) => item.id);
const sum = (view) => Object.fromEntries(view.sections.map((section) => [section.name, section.totalCents]));

// Wednesday Nov 11, 2026: the week is Mon Nov 9 – Sun Nov 15.
const MID_MONTH = [
  bill("yesterday", "2026-11-10", 1_000),
  bill("today", "2026-11-11", 2_000),
  bill("sunday", "2026-11-15", 3_000),
  bill("monday", "2026-11-16", 4_000),
  bill("month-end", "2026-11-30", 5_000),
  bill("next-month", "2026-12-01", 6_000),
  bill("paid-this-week", "2026-11-12", 7_000, { paid: true, paidOn: "2026-11-10" }),
  bill("paid-monday", "2026-11-09", 8_000, { paid: true, paidOn: "2026-11-09" }),
  bill("paid-early", "2026-11-20", 9_000, { paid: true, paidOn: "2026-11-11" }),
];

test("groups split at today, the end of the week, and the end of the month; paid bills stand apart", () => {
  const { view } = screen(MID_MONTH, "2026-11-11T17:00:00Z");
  assert.deepEqual(view.sections.map((section) => section.name), ["Overdue", "Due this week", "Later this month", "Later", "Paid"]);
  assert.deepEqual(names(view, "Overdue"), ["bill-yesterday"]);
  assert.deepEqual(names(view, "Due this week"), ["bill-today", "bill-sunday"]);
  assert.deepEqual(names(view, "Later this month"), ["bill-monday", "bill-month-end"]);
  assert.deepEqual(names(view, "Later"), ["bill-next-month"]);
  assert.deepEqual(names(view, "Paid").sort(), ["bill-paid-early", "bill-paid-monday", "bill-paid-this-week"]);
  assert.deepEqual(sum(view), { Overdue: 1_000, "Due this week": 5_000, "Later this month": 9_000, Later: 6_000, Paid: 24_000 });
});

test("the headline is Overview's billsDueSummary, and the groups add up to it", () => {
  const { snapshot, view } = screen(MID_MONTH, "2026-11-11T17:00:00Z");
  const summary = billsDueSummary(snapshot.bills);
  assert.equal(view.due.dueCents, summary.dueCents);
  assert.equal(view.due.overdue, summary.overdue);
  assert.equal(view.due.soon, summary.soon);
  assert.equal(view.due.dueCents, 6_000);
  assert.equal(view.due.overdueCents + view.due.weekCents, view.due.dueCents);
  assert.equal(sum(view).Overdue + sum(view)["Due this week"], view.due.dueCents);
  assert.equal(view.laterMonthCents, sum(view)["Later this month"]);
  // Paid bills count nowhere above, even one paid early for a later date.
  const unpaid = snapshot.bills.filter((item) => !item.paid).reduce((total, item) => total + item.amountCents, 0);
  assert.equal(view.sections.filter((section) => section.name !== "Paid").reduce((total, section) => total + section.totalCents, 0), unpaid);
  assert.equal(view.oldestOverdue, "2026-11-10");
  assert.equal(billsDueLine(view, money), "$50.00 this week + $10.00 overdue · $90.00 later this month");
});

test("marking a bill paid moves it to Paid and takes it out of the totals", () => {
  const before = screen(MID_MONTH, "2026-11-11T17:00:00Z").view;
  const after = screen(MID_MONTH.map((item) => (item.id === "bill-sunday" ? { ...item, paid: true, paidOn: "2026-11-11" } : item)), "2026-11-11T17:00:00Z");
  assert.equal(after.view.due.dueCents, before.due.dueCents - 3_000);
  assert.equal(after.view.due.dueCents, billsDueSummary(after.snapshot.bills).dueCents);
  assert.ok(names(after.view, "Paid").includes("bill-sunday"));
  assert.ok(!names(after.view, "Due this week").includes("bill-sunday"));
  // Paying the overdue one clears the overdue part of the line.
  const cleared = screen(MID_MONTH.map((item) => (item.id === "bill-yesterday" ? { ...item, paid: true, paidOn: "2026-11-11" } : item)), "2026-11-11T17:00:00Z").view;
  assert.equal(cleared.due.overdue, 0);
  assert.equal(cleared.oldestOverdue, null);
  assert.equal(billsDueLine(cleared, money), "2 bills this week · $90.00 later this month");
});

test("a week that runs into next month: those days are this week, and nothing is later this month", () => {
  // Monday Nov 30, 2026: the week is Nov 30 – Sun Dec 6.
  const bills = [bill("today", "2026-11-30", 1_000), bill("sunday", "2026-12-06", 2_000), bill("after", "2026-12-07", 3_000)];
  const { snapshot, view } = screen(bills, "2026-11-30T17:00:00Z");
  assert.deepEqual(names(view, "Due this week"), ["bill-today", "bill-sunday"]);
  assert.deepEqual(names(view, "Later"), ["bill-after"]);
  assert.equal(view.laterMonthCents, 0);
  assert.equal(view.due.dueCents, billsDueSummary(snapshot.bills).dueCents);
  assert.equal(view.due.dueCents, 3_000);
  assert.equal(billsDueLine(view, money), "2 bills this week");
});

test("late in the day in Detroit still counts as that day", () => {
  // 11:30pm Sunday Nov 15 in Detroit is 04:30 UTC Monday; the Sunday bill is still due this week, not overdue.
  const { view } = screen([bill("sunday", "2026-11-15", 1_000), bill("monday", "2026-11-16", 2_000)], "2026-11-16T04:30:00Z");
  assert.deepEqual(names(view, "Due this week"), ["bill-sunday"]);
  assert.deepEqual(names(view, "Later this month"), ["bill-monday"]);
  assert.equal(view.due.overdue, 0);
});

test("nothing due, an empty list, and a bill with no amount", () => {
  assert.equal(billsDueLine(billsView([], "2026-11-11"), money), "Nothing due this week");
  // Overdue with nothing else due this week drops the zero week part.
  assert.equal(billsDueLine({ due: { overdueCents: 4_820, weekCents: 0, soon: 1 }, laterMonthCents: 0 }, money), "$48.20 overdue");
  assert.deepEqual(billsView(undefined, "2026-11-11").sections, []);
  const view = billsView([{ id: "bill-x", group: "This week", dueDate: "2026-11-12", amountCents: null, paid: false }], "2026-11-11");
  assert.equal(view.due.dueCents, 0);
  assert.equal(view.sections[0].totalCents, 0);
});

test("each row's muted line: due or overdue, cadence, bucket, account", () => {
  const { snapshot } = screen(MID_MONTH, "2026-11-11T17:00:00Z");
  const find = (id) => snapshot.bills.find((item) => item.id === id);
  assert.equal(billLine(find("bill-yesterday"), snapshot.today, "Utilities"), "1 day overdue · Monthly · Utilities");
  assert.equal(billLine(find("bill-today"), snapshot.today, "Uncategorized"), "Due Nov 11 · Monthly · Example checking");
  assert.equal(billLine(find("bill-paid-early"), snapshot.today, ""), "Paid Nov 11 · due Nov 20 · Monthly · Example checking");
  assert.equal(billLine({ ...find("bill-next-month"), dueDate: "2027-01-15", recurrence: "yearly" }, snapshot.today, ""), "Due Jan 15, 2027 · Yearly · Example checking");
  assert.equal(billSection(find("bill-month-end"), snapshot.today), "Later this month");
});
