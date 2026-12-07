import assert from "node:assert/strict";
import test from "node:test";
import { SEED_TRANSACTIONS, categoriesSnapshot, comparePeriods, defaultCaps, installMemoryFinance, CATEGORIES } from "../lib/finance.mjs";
import { changeText } from "../lib/compare-view.mjs";
import { createUpstashStore } from "../lib/store-upstash.mjs";
import { startFakeUpstash } from "./support/fakes.mjs";

// The synthetic ledger is November 2026. Extra fictional rows give October and a year-back month some history.
const NOW = Date.parse("2026-11-20T12:00:00-05:00");
let seq = 0;
function row(date, category, type, amountCents, extra = {}) {
  seq += 1;
  return { id: `cmp-${seq}`, payee: `Sample ${seq}`, date, category, type, amountCents, source: "manual", createdAt: 1000 + seq, updatedAt: 1000 + seq, ...extra };
}
const EXTRA = [
  row("2026-10-03", "groceries", "expense", -5000),
  row("2026-10-12", "dining-out", "expense", -2000),
  row("2026-10-12", "dining-out", "refund", 500),
  row("2026-10-18", "groceries", "expense", -1500, { excluded: true }),
  row("2026-10-19", null, "transfer", -9900),
  row("2026-10-19", null, "income", 120000),
  row("2026-10-25", "groceries", "expense", -7000),
  row("2025-11-05", "groceries", "expense", -3100),
  row("2026-11-12", "transport", "expense", -4000, { excluded: true }),
];
const ROWS = [...SEED_TRANSACTIONS, ...EXTRA];
const caps = defaultCaps();

function hide(slug) {
  return CATEGORIES.map((item) => (item.slug === slug ? { ...item, hidden: true } : item));
}

function spendingTotal(rows, now, period, week, categories = CATEGORIES) {
  return categoriesSnapshot(rows, now, period, caps, categories, false, week);
}

test("week compare totals and buckets equal Spending's own weeks, excluded rows included", () => {
  const result = comparePeriods(ROWS, NOW, "week", "2026-11-09", caps);
  assert.equal(result.status, 200);
  const [current, previous] = result.body.periods;
  const thisWeek = spendingTotal(ROWS, NOW, "week", "2026-11-09");
  const lastWeek = spendingTotal(ROWS, NOW, "week", "2026-11-02");
  assert.equal(current.spentCents, thisWeek.spentCents);
  assert.equal(previous.spentCents, lastWeek.spentCents);
  assert.equal(result.body.totalChangeCents, thisWeek.spentCents - lastWeek.spentCents);
  for (const bucket of result.body.rows) {
    const own = (snap) => snap.categories.find((item) => item.slug === bucket.slug)?.spentCents ?? 0;
    assert.deepEqual(bucket.values, [own(thisWeek), own(lastWeek)], bucket.slug);
  }
  // The excluded November transport row (week of Nov 9) adds nothing.
  const withoutExclusion = comparePeriods(SEED_TRANSACTIONS, NOW, "week", "2026-11-09", caps);
  assert.equal(withoutExclusion.body.periods[0].spentCents, current.spentCents);
});

test("month compare equals Spending's month through the same day, and a hidden bucket stays out", () => {
  for (const categories of [CATEGORIES, hide("groceries")]) {
    const result = comparePeriods(ROWS, NOW, "month", "", caps, categories);
    const [current, previous, yearAgo] = result.body.periods;
    assert.equal(current.spentCents, spendingTotal(ROWS, NOW, "month", "", categories).spentCents);
    assert.equal(previous.spentCents, spendingTotal(ROWS, Date.parse("2026-10-20T12:00:00-05:00"), "month", "", categories).spentCents);
    assert.equal(yearAgo.key, "yearAgo");
    assert.equal(yearAgo.spentCents, spendingTotal(ROWS, Date.parse("2025-11-20T12:00:00-05:00"), "month", "", categories).spentCents);
    assert.equal(result.body.rows.some((item) => item.slug === "groceries"), categories === CATEGORIES);
  }
  const all = comparePeriods(ROWS, NOW, "month", "", caps).body;
  // October through the 20th: groceries 5000 only (the 1500 is excluded, the later 7000 is after the 20th),
  // dining 2000 less the 500 refund; the transfer and income add nothing.
  assert.deepEqual(all.periods[1], { key: "previous", label: "Oct 2026", range: "Oct 1–20", hasData: true, spentCents: 5000 + 1500 + 4820 });
  assert.equal(all.rows.find((item) => item.slug === "groceries").values[1], 5000);
  assert.equal(all.rows.find((item) => item.slug === "dining-out").values[1], 1500);
  assert.equal(all.rows.find((item) => item.slug === "groceries").values[2], 3100);
  assert.equal(all.inProgress, true);
});

test("a past month is whole and steps back and forward", () => {
  const oct = comparePeriods(ROWS, NOW, "month", "2026-10", caps).body;
  assert.equal(oct.periods[0].range, "Oct 2026");
  assert.equal(oct.periods[0].spentCents, spendingTotal(ROWS, Date.parse("2026-10-31T12:00:00-05:00"), "month", "").spentCents);
  assert.equal(oct.nextAnchor, "2026-11");
  assert.equal(oct.previousAnchor, "2026-09");
  assert.equal(comparePeriods(ROWS, NOW, "month", "2026-11", caps).body.nextAnchor, null);
});

test("a period with no recorded rows reads No data, never $0", () => {
  const sep = comparePeriods(ROWS, NOW, "month", "2026-10", caps).body;
  assert.equal(sep.periods[1].hasData, false);
  assert.equal(sep.periods[1].spentCents, null);
  assert.equal(sep.totalChangeCents, null);
  assert.ok(sep.rows.length > 0);
  for (const bucket of sep.rows) {
    assert.equal(bucket.values[1], null);
    assert.equal(bucket.changeCents, null);
  }
  // A period with rows but no spending is a real $0.
  const income = [row("2026-10-04", null, "income", 5000), row("2026-11-04", "groceries", "expense", -800)];
  const zero = comparePeriods(income, NOW, "month", "", caps).body;
  assert.equal(zero.periods[1].hasData, true);
  assert.equal(zero.periods[1].spentCents, 0);
  assert.equal(changeText(null), "No data");
  assert.equal(changeText(0), "No change");
  assert.equal(changeText(-1250), "−$12.50");
  assert.equal(changeText(500), "+$5");
  // Nothing at all.
  const empty = comparePeriods([], NOW, "week", "", caps).body;
  assert.ok(empty.periods.every((item) => item.spentCents === null && !item.hasData));
  assert.equal(empty.previousAnchor, null);
});

test("year-ago appears only when that month has data; bad input is refused", () => {
  assert.equal(comparePeriods(SEED_TRANSACTIONS, NOW, "month", "", caps).body.periods.length, 2);
  assert.equal(comparePeriods(ROWS, NOW, "week", "2026-12-14", caps).status, 400);
  assert.equal(comparePeriods(ROWS, NOW, "month", "2026-12", caps).status, 400);
  assert.equal(comparePeriods(ROWS, NOW, "month", "soon", caps).status, 400);
  assert.equal(comparePeriods(ROWS, NOW, "week", "nope", caps).status, 400);
  assert.equal(comparePeriods(ROWS, NOW, "year", "", caps).status, 400);
});

test("memory and Upstash stores answer the same", async () => {
  const memory = installMemoryFinance({});
  const fake = await startFakeUpstash();
  try {
    const store = createUpstashStore({ url: fake.url, token: fake.token, env: { VERCEL_ENV: "preview" } });
    for (const [period, anchor] of [["week", "2026-11-09"], ["month", ""], ["month", "2026-10"]]) {
      const left = await memory.financeCompare(NOW, period, anchor);
      const right = await store.financeCompare(NOW, period, anchor);
      assert.equal(left.status, 200);
      assert.deepEqual(right, left);
    }
  } finally {
    fake.stop();
  }
});
