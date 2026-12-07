import assert from "node:assert/strict";
import test from "node:test";
import { addMonths, MAX_MONTHS, payoffPlans } from "../lib/payoff.mjs";

const debt = (id, balanceCents, rateBps, minimumCents, extra = {}) => ({ id, name: id.toUpperCase(), type: "loan", balanceCents, rateBps, minimumCents, ...extra });
const plan = (result, name) => result.plans.find((item) => item.strategy === name);

// Hand-checked. A: $1,000 at 12% (1%/month), $500 minimum. B: $500 at 24% (2%/month), $250 minimum.
// Minimums only. A: 1000 + 10.00 interest - 500 = 510; 510 + 5.10 - 500 = 15.10; 15.10 + 0.15 paid in month 3. Interest 10.00 + 5.10 + 0.15 = 15.25.
// B: 500 + 10.00 - 250 = 260; 260 + 5.20 - 250 = 15.20; 15.20 + 0.30 paid in month 3. Interest 10.00 + 5.20 + 0.30 = 15.50. Total $30.75.
const TWO = [debt("a", 100_000, 1200, 50_000), debt("b", 50_000, 2400, 25_000)];

test("payoff: a known two-debt example matches the hand-checked months and interest", () => {
  const result = payoffPlans(TWO, { today: "2026-12-07" });
  const minimums = plan(result, "minimums");
  assert.equal(minimums.months, 3);
  assert.equal(minimums.totalInterestCents, 3075);
  assert.equal(minimums.debtFree, "2027-03");
  assert.deepEqual(minimums.payoffs.map((item) => [item.id, item.month]), [["a", 3], ["b", 3]]);
  assert.equal(result.plans.length, 3);
  assert.deepEqual(result.unknown, []);
});

test("payoff: extra goes to the highest APR first and reduces months and interest", () => {
  // Extra $100. Month 1: both get their minimum, B (highest APR) gets the extra: B 260 - 100 = 160.
  // Month 2: B 160 + 3.20 = 163.20 paid off. A 510 + 5.10 = 515.10, minimum 500 plus B's freed money clears it. Interest 28.30.
  const result = payoffPlans(TWO, { extraCents: 10_000, today: "2026-12-07" });
  const avalanche = plan(result, "avalanche");
  assert.equal(avalanche.months, 2);
  assert.equal(avalanche.totalInterestCents, 2830);
  assert.equal(avalanche.debtFree, "2027-02");
  assert.equal(plan(result, "minimums").months, 3, "minimums only ignores the extra");
  assert.ok(avalanche.months < plan(payoffPlans(TWO), "minimums").months);
});

test("payoff: avalanche and snowball clear debts in different order, and avalanche pays less interest", () => {
  const debts = [debt("a", 100_000, 2400, 5_000), debt("b", 50_000, 1200, 5_000)];
  const result = payoffPlans(debts, { extraCents: 10_000 });
  const avalanche = plan(result, "avalanche");
  const snowball = plan(result, "snowball");
  assert.deepEqual(avalanche.payoffs.map((item) => item.id), ["a", "b"], "highest APR first");
  assert.deepEqual(snowball.payoffs.map((item) => item.id), ["b", "a"], "smallest balance first");
  assert.ok(avalanche.totalInterestCents < snowball.totalInterestCents);
  assert.ok(snowball.months >= avalanche.months);
});

test("payoff: a paid-off debt's minimum rolls into the next one, but not under minimums only", () => {
  const debts = [debt("small", 10_000, 0, 5_000), debt("big", 100_000, 0, 5_000)];
  // 0% so the numbers are exact. Small clears in month 2, then big gets 10,000 a month.
  const rolled = plan(payoffPlans(debts), "snowball");
  // Months 1-2: big pays 5,000 each (10,000), then 10,000 a month: 90,000 left / 10,000 = 9 more months.
  assert.equal(rolled.months, 11);
  assert.equal(rolled.totalInterestCents, 0);
  const minimums = plan(payoffPlans(debts), "minimums");
  assert.equal(minimums.months, 20, "big keeps paying 5,000 alone");
});

test("payoff: a plan that never pays off says so", () => {
  // $10,000 at 24% is $200 interest a month; a $150 minimum never catches up.
  const result = payoffPlans([debt("a", 1_000_000, 2400, 15_000)], { today: "2026-12-07" });
  const minimums = plan(result, "minimums");
  assert.equal(minimums.never, true);
  assert.equal(minimums.months, null);
  assert.equal(minimums.debtFree, null);
  assert.equal(minimums.totalInterestCents, null);
  assert.equal(minimums.payoffs[0].never, true);
  assert.ok(MAX_MONTHS === 600);
  // Enough extra pays it off.
  assert.equal(plan(payoffPlans([debt("a", 1_000_000, 2400, 15_000)], { extraCents: 50_000 }), "avalanche").never, false);
});

test("payoff: a missing rate or minimum goes to unknown with the reason, and is never guessed", () => {
  const result = payoffPlans([
    debt("ok", 50_000, 1200, 5_000),
    debt("norate", 40_000, undefined, 4_000),
    debt("nomin", 30_000, 1500, undefined),
    debt("neither", 20_000, undefined, undefined),
    debt("zeromin", 10_000, 1500, 0),
  ]);
  assert.deepEqual(result.debts.map((item) => item.id), ["ok"]);
  assert.deepEqual(Object.fromEntries(result.unknown.map((item) => [item.id, item.reason])), {
    norate: "No rate",
    nomin: "No minimum payment",
    neither: "No rate or minimum payment",
    zeromin: "No minimum payment",
  });
  assert.ok(result.plans.every((item) => item.payoffs.length === 1), "unknown debts are not in any plan");
});

test("payoff: an owed item counts at 0% only when it has a minimum", () => {
  const result = payoffPlans([
    debt("friend", 30_000, undefined, 10_000, { type: "owed" }),
    debt("later", 30_000, undefined, undefined, { type: "owed" }),
    debt("loan", 30_000, undefined, 10_000, { type: "loan" }),
  ]);
  assert.deepEqual(result.debts.map((item) => [item.id, item.rateBps, item.zeroRate]), [["friend", 0, true]]);
  assert.deepEqual(result.unknown.map((item) => item.id).sort(), ["later", "loan"]);
  const minimums = plan(result, "minimums");
  assert.equal(minimums.months, 3);
  assert.equal(minimums.totalInterestCents, 0);
});

test("payoff: no debts gives an empty result with no plans", () => {
  for (const input of [[], undefined, null, [debt("paid", 0, 1200, 5_000)]]) {
    const result = payoffPlans(input);
    assert.equal(result.empty, true);
    assert.deepEqual(result.plans, []);
    assert.deepEqual(result.unknown, []);
  }
});

test("payoff: only unknown debts is not empty and has no plans", () => {
  const result = payoffPlans([debt("a", 10_000, undefined, undefined)]);
  assert.equal(result.empty, false);
  assert.deepEqual(result.plans, []);
  assert.equal(result.unknown.length, 1);
});

test("payoff: more extra means fewer months, a strategy can be picked, and the months land on a date", () => {
  const debts = [debt("a", 500_000, 1800, 12_000), debt("b", 250_000, 2400, 8_000)];
  let last = Infinity;
  for (const extra of [0, 5_000, 20_000, 50_000]) {
    const months = plan(payoffPlans(debts, { extraCents: extra }), "avalanche").months;
    assert.ok(months <= last, `extra ${extra}`);
    last = months;
  }
  assert.ok(last < plan(payoffPlans(debts), "avalanche").months);
  const one = payoffPlans(debts, { strategy: "snowball", extraCents: 5_000, today: "2026-12-31" });
  assert.deepEqual(one.plans.map((item) => item.strategy), ["snowball"]);
  assert.equal(one.plans[0].debtFree, addMonths("2026-12", one.plans[0].months));
  assert.equal(addMonths("2026-12", 1), "2027-01");
  assert.equal(addMonths("2026-11", 14), "2028-01");
  assert.ok(one.assumptions.length >= 6);
});
