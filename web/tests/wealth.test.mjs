import assert from "node:assert/strict";
import test from "node:test";
import { debtFree, extraMax, goalPace, monthsUntil, netWorthHistory, netWorthPace, wealthGoals, wealthSnapshot, zeroDate, avalancheOrder, monthsText } from "../lib/wealth.mjs";
import { handleFinanceOverview } from "../lib/api.mjs";
import { addDays } from "../lib/bills.mjs";
import { installMemoryFinance, seedBalanceHistory } from "../lib/finance.mjs";
import { createLimiter } from "../lib/ratelimit.mjs";
import { createStore, login } from "../lib/sessions.mjs";

// Fictional figures only.
const TODAY = "2026-12-18";

/** A daily history ending today, `days` long, moving `perDay` cents a day from `start`. */
function history(days, start, perDay) {
  return Array.from({ length: days }, (_, at) => ({ date: addDays(TODAY, at - days + 1), cents: start + at * perDay }));
}

test("net worth change is measured from the first recorded day", () => {
  const points = [
    { date: "2026-11-02", cents: -690_000 },
    { date: "2026-11-20", cents: -500_000 },
    { date: TODAY, cents: -233_200 },
  ];
  const result = netWorthHistory(points, -233_200);
  assert.equal(result.historyStart, "2026-11-02");
  assert.deepEqual(result.change, { deltaCents: 456_800, since: "2026-11-02" });
  assert.equal(result.valueCents, -233_200);
});

test("one recorded day has no change and no pace", () => {
  const result = netWorthHistory([{ date: TODAY, cents: 10_000 }], 10_000);
  assert.equal(result.change, null);
  assert.equal(result.pace, null);
  assert.deepEqual(result.ahead, []);
  assert.equal(result.historyStart, TODAY);
});

test("undated and malformed points are not history", () => {
  const result = netWorthHistory([{ date: null, cents: 1 }, { date: "Dec 1", cents: 2 }, { date: TODAY, cents: 1.5 }], 5);
  assert.deepEqual(result.points, []);
  assert.equal(result.change, null);
  assert.equal(result.valueCents, 5);
});

test("pace is the average daily change over the last 90 days", () => {
  // 200 days of history: flat for the first 110 days, then +$10 a day for the last 90.
  const flat = history(110, 0, 0).map((point) => ({ ...point, date: addDays(point.date, -90) }));
  const rising = history(90, 1_000, 1_000);
  const pace = netWorthPace([...flat, ...rising]);
  assert.equal(pace.days, 90);
  assert.equal(pace.from, addDays(TODAY, -90));
  assert.equal(pace.perDayCents, 1_000);
});

test("pace uses all history when it is shorter than 90 days, and needs 14 days", () => {
  assert.equal(netWorthPace(history(30, 0, 500)).perDayCents, 500);
  assert.equal(netWorthPace(history(15, 0, 500)).days, 14);
  assert.equal(netWorthPace(history(14, 0, 500)), null, "13 days apart is too short to call a pace");
  // Gaps are spaced by real dates, not by points.
  const gappy = [{ date: "2026-11-18", cents: 0 }, { date: TODAY, cents: 30_000 }];
  assert.equal(netWorthPace(gappy).perDayCents, 1_000);
});

test("the dotted line carries the pace forward and dates zero when net worth is negative and rising", () => {
  const result = netWorthHistory(history(61, -100_000, 1_000), -40_000);
  assert.equal(result.pace.perDayCents, 1_000);
  assert.equal(result.ahead.length, 2);
  assert.deepEqual(result.ahead[0], { date: TODAY, cents: -40_000 });
  assert.equal(result.ahead[1].date, addDays(TODAY, 60));
  assert.equal(result.ahead[1].cents, 20_000);
  assert.equal(result.zero, addDays(TODAY, 40));
  // Falling, or already above zero: no zero date.
  assert.equal(zeroDate({ date: TODAY, cents: -40_000 }, { perDayCents: -10 }), null);
  assert.equal(zeroDate({ date: TODAY, cents: 40_000 }, { perDayCents: 10 }), null);
  // A crawl that takes more than ten years is not dated.
  assert.equal(zeroDate({ date: TODAY, cents: -10_000_000 }, { perDayCents: 1 }), null);
});

test("goal pace: behind, on track, done and open", () => {
  assert.equal(monthsUntil(TODAY, "2027-07-01"), 7);
  const goal = { savedCents: 410_000, targetCents: 600_000, monthlyCents: 30_000, targetDate: "2027-07-01" };
  assert.equal(goalPace(goal, TODAY), "on-track", "7 x $300 = $2,100 covers the $1,900 left");
  assert.equal(goalPace({ ...goal, monthlyCents: 27_000 }, TODAY), "behind", "7 x $270 = $1,890 is $10 short");
  assert.equal(goalPace({ ...goal, monthlyCents: 27_143 }, TODAY), "on-track", "the edge counts in cents");
  assert.equal(goalPace({ ...goal, targetDate: "2026-12-31" }, TODAY), "behind", "this month is past saving into");
  assert.equal(goalPace({ ...goal, savedCents: 600_000 }, TODAY), "done");
  assert.equal(goalPace({ ...goal, targetDate: undefined }, TODAY), "open");
  assert.equal(goalPace({ ...goal, monthlyCents: 0 }, TODAY), "behind");
});

test("Wealth's goals skip paused ones and keep Plan's colors", () => {
  const goals = [
    { slug: "trip", name: "Trip (example)", savedCents: 165_000, targetCents: 240_000, monthlyCents: 1_000, targetDate: "2027-05-15" },
    { slug: "paused", name: "Paused (example)", note: "Paused", savedCents: 1, targetCents: 2 },
    { slug: "laptop", name: "Laptop (example)", savedCents: 70_000, targetCents: 140_000, monthlyCents: 7_500 },
  ];
  const rows = wealthGoals(goals, TODAY);
  assert.deepEqual(rows.map((row) => row.slug), ["trip", "laptop"]);
  assert.equal(rows[0].pace, "behind");
  assert.equal(rows[0].by, "May 2027");
  assert.equal(rows[0].color, "var(--data-blue)");
  assert.equal(rows[1].pace, "open");
  assert.equal(rows[1].pct, 50);
});

const DEBTS = [
  { id: "card", name: "Card (example)", balanceCents: 124_000, rateBps: 2_290, minimumCents: 3_500 },
  { id: "loan-a", name: "Loan A (example)", balanceCents: 620_000, rateBps: 590, minimumCents: 6_800 },
  { id: "loan-b", name: "Loan B (example)", balanceCents: 540_000, rateBps: 540, minimumCents: 6_200 },
];

test("the debt-free month moves sooner as the extra payment grows", () => {
  const base = debtFree(DEBTS, 0, TODAY);
  assert.equal(base.soonerMonths, 0);
  assert.match(base.month, /^\d{4}-\d{2}$/);
  let last = base.months;
  for (const extra of [5_000, 14_100, 30_000, 60_000]) {
    const plan = debtFree(DEBTS, extra, TODAY);
    assert.ok(plan.months < last, `${extra} clears sooner`);
    assert.equal(plan.soonerMonths, base.months - plan.months);
    last = plan.months;
  }
  const plan = debtFree(DEBTS, 14_100, TODAY);
  const [year, month] = TODAY.split("-").map(Number);
  const index = year * 12 + month - 1 + plan.months;
  assert.equal(plan.month, `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`);
  // The avalanche pays the highest rate first.
  assert.equal(plan.first.id, "card");
  assert.equal(avalancheOrder(DEBTS)[0].id, "card");
});

test("a minimum below the interest never clears until the extra covers it", () => {
  const stuck = [{ id: "big", name: "Big (example)", balanceCents: 1_000_000, rateBps: 2_400, minimumCents: 10_000 }];
  const none = debtFree(stuck, 0, TODAY);
  assert.equal(none.never, true);
  assert.equal(none.month, null);
  const some = debtFree(stuck, 20_000, TODAY);
  assert.equal(some.never, false);
  assert.equal(some.soonerMonths, null, "nothing to be sooner than");
  assert.equal(debtFree([], 0, TODAY), null);
});

test("the extra slider tops out at twice the minimums, at least $500", () => {
  assert.equal(extraMax(DEBTS), 50_000);
  assert.equal(extraMax([{ minimumCents: 40_010 }]), 85_000);
  assert.equal(monthsText(15), "1 yr 3 mo");
  assert.equal(monthsText(5), "5 mo");
  assert.equal(monthsText(24), "2 yr");
});

test("the snapshot: Have and Owe from the roll-up, a negative net worth as it is, debts split for the payoff", () => {
  const accounts = [
    { id: "chk", name: "Checking (example)", type: "checking", group: "Banking", balanceCents: 100_000 },
    { id: "card", name: "Card (example)", type: "credit card", balanceCents: 124_000, rateBps: 2_290, minimumCents: 3_500 },
    { id: "loan", name: "Loan (example)", type: "student", balanceCents: 200_000 },
    { id: "gone", name: "Closed (example)", type: "loan", balanceCents: 900_000, rateBps: 500, minimumCents: 100, closed: true },
  ];
  const card = { key: "netWorth", source: "daily", valueCents: -224_000, historyStart: "2026-12-01", points: [{ date: "2026-12-01", cents: -300_000, label: "" }, { date: TODAY, cents: -224_000, label: "" }] };
  const result = wealthSnapshot({ accounts, goals: [], card, today: TODAY });
  assert.equal(result.haveCents, 100_000);
  assert.equal(result.oweCents, 324_000);
  assert.equal(result.netWorth.valueCents, -224_000);
  assert.equal(result.netWorth.change.deltaCents, 76_000);
  assert.deepEqual(result.debts.map((debt) => debt.id), ["card"]);
  assert.deepEqual(result.unknownDebts.map((debt) => [debt.id, debt.reason]), [["loan", "No rate or minimum payment"]]);
  assert.deepEqual(result.sides.map((side) => side.label), ["Have", "Owe"]);
  // The preview curve (undated) is never history.
  const preview = wealthSnapshot({ accounts, goals: [], card: { ...card, source: "series", points: [{ date: null, cents: 1 }, { date: null, cents: 2 }] }, today: TODAY });
  assert.deepEqual(preview.netWorth.points, []);
  assert.equal(preview.netWorth.historyStart, "2026-12-01");
});

test("overview carries Wealth only when asked, with the whole history", async () => {
  const env = { JOEHUB_DEV_AUTH: "1", JOEHUB_SESSION_SECRET: "wealth-unit-secret-value", NODE_ENV: "development" };
  const now = Date.parse("2026-12-18T17:00:00Z");
  const store = installMemoryFinance(createStore());
  const session = login({ username: "synthetic", password: "synthetic", device_label: "wealth" }, env, store, now);
  const headers = new Headers({ cookie: `joehub_session=${session.cookie}` });
  const limiter = createLimiter(60);
  const plain = await handleFinanceOverview(headers, env, store, limiter, now, "direct", "http://127.0.0.1/api/finance/overview");
  assert.equal(plain.body.wealth, undefined);
  const result = await handleFinanceOverview(headers, env, store, limiter, now, "direct", "http://127.0.0.1/api/finance/overview?wealth=1&range=All");
  assert.equal(result.status, 200);
  const wealth = result.body.wealth;
  assert.equal(wealth.today, "2026-12-18");
  const netWorth = result.body.metrics.cards.find((item) => item.key === "netWorth");
  assert.equal(wealth.netWorth.valueCents, netWorth.valueCents);
  assert.equal(wealth.haveCents - wealth.oweCents, netWorth.valueCents);
  assert.ok(wealth.goals.length > 0);
  assert.ok(wealth.debts.length > 0, "the synthetic loans have terms");
});

test("the dev history seed is 120 fictional days before the clock's day", () => {
  const accounts = [{ id: "chk", type: "checking", balanceCents: 100_000 }, { id: "loan", type: "student", balanceCents: 500_000 }];
  const rows = seedBalanceHistory(accounts, Date.parse("2026-12-18T17:00:00Z"));
  assert.equal(rows.length, 120);
  assert.equal(rows[0].date, "2026-08-20");
  assert.equal(rows.at(-1).date, "2026-12-17");
  assert.ok(rows.every((row) => [row.netWorthCents, row.cashCents, row.debtCents].every(Number.isInteger)));
  assert.ok(rows[0].netWorthCents < rows.at(-1).netWorthCents, "it rises toward today");
  assert.deepEqual(seedBalanceHistory([], Date.now()), []);
});
