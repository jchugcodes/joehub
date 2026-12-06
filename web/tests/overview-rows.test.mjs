import assert from "node:assert/strict";
import test from "node:test";
import { categoriesSnapshot, overview, SEED_TRANSACTIONS } from "../lib/finance.mjs";
import { anyCents, billsRowSummary, billsStale, BILLS_REFRESH_MS, monthCashFlow, weekCapsNote, weekCapsSummary } from "../lib/overview-rows.mjs";

const NOW = Date.parse("2026-11-10T15:00:00-05:00");

test("week row sums capped buckets against their caps and names what is over", () => {
  const caps = [
    { name: "Groceries", spentCents: 10_800, capCents: 12_000, state: "near", status: "$12 left" },
    { name: "Dining Out", spentCents: 9_200, capCents: 8_000, state: "over", status: "$12 over" },
    { name: "Bills & Utilities", spentCents: 6_410, capCents: 0, state: "none", status: "No estimate" },
    { name: "Fun", spentCents: 0, capCents: null, state: "none", status: "No estimate" },
  ];
  const summary = weekCapsSummary(caps);
  // Bills & Utilities has no cap, so its $64.10 is not counted against the caps.
  assert.equal(summary.spentCents, 20_000);
  assert.equal(summary.capCents, 20_000);
  // The fallback total counts every bucket, capped or not.
  assert.equal(summary.totalCents, 26_410);
  const noCaps = weekCapsSummary([caps[2], caps[3]]);
  assert.equal(noCaps.capCents, 0);
  assert.equal(noCaps.totalCents, 6_410);
  assert.deepEqual(summary.over, [{ name: "Dining Out", status: "$12 over" }]);
  assert.equal(weekCapsNote(summary, 6), "Dining Out $12 over");
  const twoOver = weekCapsSummary([...caps, { name: "Shopping", spentCents: 9_000, capCents: 7_500, state: "over", status: "$15 over" }]);
  assert.equal(weekCapsNote(twoOver, 6), "Dining Out and 1 more over");
  assert.equal(weekCapsNote(weekCapsSummary([caps[0]]), 6), "6 days left");
  assert.equal(weekCapsNote(weekCapsSummary([caps[0]]), 1), "1 day left");
  assert.equal(weekCapsNote(weekCapsSummary([caps[0]]), null), "");
  assert.deepEqual(weekCapsSummary(undefined), { spentCents: 0, capCents: 0, totalCents: 0, over: [] });
});

test("week row matches the Spending week view it links to", () => {
  const body = overview(SEED_TRANSACTIONS, NOW, "", "YTD").body;
  const spending = categoriesSnapshot(SEED_TRANSACTIONS, NOW, "week");
  const summary = weekCapsSummary(body.caps);
  assert.equal(summary.spentCents, spending.cappedSpentCents);
  assert.equal(summary.capCents, spending.budgetCents);
  assert.ok(summary.spentCents < spending.spentCents, "the week total also holds uncapped and uncategorized spending");
});

test("cash flow is income minus spending for the current month, and it adds up", () => {
  const flow = {
    Month: [
      { key: "2026-10", incomeCents: 470_000, spentCents: 512_000, current: false },
      { key: "2026-11", incomeCents: 235_000, spentCents: 112_600, current: true },
    ],
  };
  assert.deepEqual(monthCashFlow(flow), { incomeCents: 235_000, spentCents: 112_600, netCents: 122_400 });
  const over = monthCashFlow({ Month: [{ key: "2026-11", incomeCents: 100_000, spentCents: 142_000, current: true }] });
  assert.equal(over.netCents, -42_000);
  assert.equal(over.incomeCents - over.spentCents, over.netCents);
  assert.equal(monthCashFlow({ Month: [] }), null);
  assert.equal(monthCashFlow(undefined), null);
});

test("cash flow spending equals Spent this month on stored transactions", () => {
  const body = overview(SEED_TRANSACTIONS, NOW, "", "YTD", undefined, { env: {} }).body;
  const flow = monthCashFlow(body.flow);
  assert.ok(flow);
  assert.equal(flow.spentCents, body.month.spentCents);
});

test("bills row: the monthly cost of every recurring bill and the next autopay, as on Bills", () => {
  // Fictional. Nov 11, 2026. Weekly is × 52 / 12 and yearly / 12; paid or past bills still count, and a
  // past date rolls to its next autopay instead of showing overdue.
  const bills = [
    { id: "bill-a", name: "Water (example)", amountCents: 4_820, dueDate: "2026-11-09", recurrence: "monthly", paid: false },
    { id: "bill-b", name: "Streaming (example)", amountCents: 4_675, dueDate: "2026-11-12", recurrence: "monthly", paid: true },
    { id: "bill-c", name: "Lawn (example)", amountCents: 4_000, dueDate: "2026-11-13", recurrence: "weekly", paid: false },
    { id: "bill-d", name: "Membership (example)", amountCents: 9_900, dueDate: "2027-01-15", recurrence: "yearly", paid: false },
  ];
  const summary = billsRowSummary(bills, "2026-11-11");
  // (4,820 + 4,675) + 4,000 × 52 / 12 + 9,900 / 12 = 9,495 + 17,333.33 + 825 = 27,653.33.
  assert.equal(summary.monthlyCents, 27_653);
  assert.equal(summary.count, 4);
  assert.equal(summary.note, "a month · next Streaming (example), Nov 12");
  // Water's Nov 9 has passed: it autopays Dec 9, so on Dec 1 it is next.
  assert.equal(billsRowSummary([bills[0]], "2026-12-01").note, "a month · next Water (example), Dec 9");
  assert.deepEqual(billsRowSummary(undefined, "2026-11-11"), { monthlyCents: 0, count: 0, note: "No recurring bills" });
});

test("bills are read again after a minute or when the day turns, not on every refresh", () => {
  const at = Date.parse("2026-11-10T09:00:00-05:00");
  const last = { at, day: "2026-11-10" };
  assert.equal(billsStale(null, at, "2026-11-10"), true);
  assert.equal(billsStale(last, at + 10_000, "2026-11-10"), false);
  assert.equal(billsStale(last, at + BILLS_REFRESH_MS - 1, "2026-11-10"), false);
  assert.equal(billsStale(last, at + BILLS_REFRESH_MS, "2026-11-10"), true);
  assert.equal(billsStale(last, at + 5_000, "2026-11-11"), true);
  // A failed read records its time with no day: it waits a minute before trying again, not every poll.
  assert.equal(billsStale({ at, day: "" }, at + 15_000, "2026-11-10"), false);
  assert.equal(billsStale({ at, day: "" }, at + BILLS_REFRESH_MS, "2026-11-10"), true);
});

test("cash flow shows cents on all three figures when any has cents, so they add up", () => {
  assert.equal(anyCents(100_100, 50_000, 50_100), false);
  assert.equal(anyCents(100_150, 50_000, 50_150), true);
  assert.equal(anyCents(235_000, 112_650, 122_350), true);
  assert.equal(anyCents(-42_000), false);
  assert.equal(anyCents(-42_001), true);
});
