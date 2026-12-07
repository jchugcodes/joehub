import assert from "node:assert/strict";
import test from "node:test";
import { forecastCashflow } from "../lib/forecast.mjs";

// Fictional accounts and bills only. Days are America/Detroit; the "now" below is Fri Nov 20, 2026, 12:00 ET.
const NOW = Date.parse("2026-11-20T12:00:00-05:00");

function account(id, balanceCents, extra = {}) {
  return { id, name: `${id} (example)`, type: "checking", group: "Banking", balanceCents, balanceAsOf: "2026-11-20T15:00:00.000Z", stale: false, closed: false, hiddenFromNetWorth: false, ...extra };
}

function bill(id, dueDate, amountCents, extra = {}) {
  return { id: `bill-${id}`, name: `${id} (example)`, amountCents, dueDate, recurrence: "monthly", accountId: "acct-a", ...extra };
}

test("bills reduce the balance on their dates, and the running balance, lowest point and end follow", () => {
  const result = forecastCashflow([account("acct-a", 100_000)], [bill("rent", "2026-11-25", 60_000), bill("phone", "2026-12-05", 5_000)], NOW);
  assert.equal(result.empty, false);
  assert.equal(result.startCents, 100_000);
  assert.deepEqual(result.events.map((event) => [event.date, event.amountCents, event.balanceCents]), [
    ["2026-11-25", -60_000, 40_000],
    ["2026-12-05", -5_000, 35_000],
    // Monthly: rent again on Dec 25, inside the 30 days (ends Dec 20, so not here).
  ]);
  assert.equal(result.end, "2026-12-20");
  assert.equal(result.endCents, 35_000);
  assert.equal(result.daily.length, 31);
  assert.deepEqual(result.daily[0], { date: "2026-11-20", balanceCents: 100_000 });
  assert.deepEqual(result.daily.find((day) => day.date === "2026-11-24"), { date: "2026-11-24", balanceCents: 100_000 });
  assert.deepEqual(result.daily.find((day) => day.date === "2026-11-25"), { date: "2026-11-25", balanceCents: 40_000 });
  assert.deepEqual(result.lowest, { date: "2026-12-05", balanceCents: 35_000 });
});

test("a recurring bill lands on every date inside the window; weekly repeats, a bill due today counts today", () => {
  const result = forecastCashflow([account("acct-a", 50_000)], [bill("lawn", "2026-11-13", 4_000, { recurrence: "weekly" }), bill("today", "2026-11-20", 1_000)], NOW);
  const lawn = result.events.filter((event) => event.billId === "bill-lawn").map((event) => event.date);
  // Nov 13 + 7n: Nov 20, 27, Dec 4, 11, 18.
  assert.deepEqual(lawn, ["2026-11-20", "2026-11-27", "2026-12-04", "2026-12-11", "2026-12-18"]);
  // Monthly, due today: Nov 20, and again Dec 20, the last day of the window.
  assert.deepEqual(result.events.filter((event) => event.billId === "bill-today").map((event) => event.date), ["2026-11-20", "2026-12-20"]);
  assert.equal(result.endCents, 50_000 - 5 * 4_000 - 2 * 1_000);
});

test("a bill with no amount is listed as unknown and never counted", () => {
  const result = forecastCashflow([account("acct-a", 20_000)], [bill("mystery", "2026-11-22", null), bill("zero", "2026-11-22", 0), bill("known", "2026-11-23", 3_000)], NOW);
  assert.deepEqual(result.unknowns.map((item) => [item.billId, item.kind]), [["bill-mystery", "amount"], ["bill-zero", "amount"]]);
  assert.deepEqual(result.events.map((event) => event.billId), ["bill-known"]);
  assert.equal(result.endCents, 17_000);
});

test("a bill paid from an account outside cash is unknown, not subtracted", () => {
  const result = forecastCashflow([account("acct-a", 20_000), account("acct-b", 9_999, { type: "brokerage", group: "Investments" })], [bill("odd", "2026-11-22", 5_000, { accountId: "acct-b" })], NOW);
  assert.equal(result.events.length, 0);
  assert.equal(result.unknowns[0].kind, "account");
  assert.equal(result.startCents, 20_000);
});

test("cash is the Banking group only: closed, hidden and group-hidden accounts and cards stay out", () => {
  const result = forecastCashflow(
    [
      account("acct-a", 10_000),
      account("acct-s", 5_000, { type: "savings" }),
      account("acct-closed", 7_000, { closed: true }),
      account("acct-hidden", 7_000, { hiddenFromNetWorth: true, group: "Hidden" }),
      account("acct-grouphidden", 7_000, { groupHidden: true }),
      account("acct-card", 7_000, { type: "credit card", group: "Cards" }),
    ],
    [],
    NOW,
  );
  assert.equal(result.startCents, 15_000);
  assert.equal(result.endCents, 15_000);
  assert.deepEqual(result.lowest, { date: "2026-11-20", balanceCents: 15_000 });
});

test("a stale balance is flagged with its names and its oldest as-of date, never passed off as live", () => {
  const result = forecastCashflow(
    [account("acct-a", 10_000, { stale: true, balanceAsOf: "2026-11-08T14:14:00.000Z" }), account("acct-s", 5_000, { balanceAsOf: "2026-11-20T15:00:00.000Z" })],
    [],
    NOW,
  );
  assert.equal(result.stale, true);
  assert.deepEqual(result.staleAccounts, ["acct-a (example)"]);
  assert.equal(result.asOf, "2026-11-08T14:14:00.000Z");
  assert.equal(forecastCashflow([account("acct-a", 10_000)], [], NOW).stale, false);
});

test("with no cash accounts the forecast is empty and invents nothing", () => {
  for (const accounts of [[], undefined, [account("acct-card", 1_000, { type: "credit card", group: "Cards" })]]) {
    const result = forecastCashflow(accounts, [bill("rent", "2026-11-25", 60_000)], NOW);
    assert.equal(result.empty, true);
    assert.equal(result.startCents, null);
    assert.equal(result.endCents, null);
    assert.equal(result.lowest, null);
    assert.deepEqual(result.events, []);
  }
});

test("a balance that dips below zero shows as the lowest point", () => {
  const result = forecastCashflow([account("acct-a", 10_000)], [bill("big", "2026-11-30", 25_000)], NOW);
  assert.deepEqual(result.lowest, { date: "2026-11-30", balanceCents: -15_000 });
});

test("month-end: a bill due on the 31st lands on the last day of shorter months and returns to the 31st", () => {
  // Detroit "now" is Jan 25, 2027; the window runs to Feb 24, so only Jan 31 falls inside.
  const january = forecastCashflow([account("acct-a", 10_000)], [bill("end", "2026-12-31", 1_000)], Date.parse("2027-01-25T12:00:00-05:00"), 40);
  assert.deepEqual(january.events.map((event) => event.date), ["2027-01-31", "2027-02-28"]);
  const spring = forecastCashflow([account("acct-a", 10_000)], [bill("end", "2026-12-31", 1_000)], Date.parse("2027-03-01T12:00:00-05:00"), 31);
  assert.deepEqual(spring.events.map((event) => event.date), ["2027-03-31"]);
});

test("the day is the Detroit day: 9 PM ET Nov 30 is already Dec 1 in UTC, but still Nov 30 here", () => {
  const lateNight = Date.parse("2026-12-01T02:00:00Z");
  const result = forecastCashflow([account("acct-a", 10_000)], [bill("last", "2026-11-30", 1_000, { recurrence: "yearly" }), bill("first", "2026-12-01", 2_000, { recurrence: "yearly" })], lateNight);
  assert.equal(result.today, "2026-11-30");
  assert.deepEqual(result.events.map((event) => [event.date, event.billId]), [["2026-11-30", "bill-last"], ["2026-12-01", "bill-first"]]);
});

test("the end of the window is included, the day after is not; daylight saving change does not shift days", () => {
  // Nov 1, 2026 is the fall-back day in Detroit. A 30-day window from Oct 20 ends Nov 19.
  const now = Date.parse("2026-10-20T12:00:00-04:00");
  const result = forecastCashflow([account("acct-a", 10_000)], [bill("edge", "2026-11-19", 1_000, { recurrence: "yearly" }), bill("past", "2026-11-20", 1_000, { recurrence: "yearly" })], now);
  assert.equal(result.end, "2026-11-19");
  assert.deepEqual(result.events.map((event) => event.date), ["2026-11-19"]);
  assert.equal(result.daily.length, 31);
});
