import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { categoriesSnapshot, defaultCaps, overview, SEED_CATEGORIES, SEED_TRANSACTIONS, transactionsForWeek } from "../lib/finance.mjs";
import { capsPath } from "../lib/spending-href.mjs";
import { weekSplit } from "../lib/spending-week.mjs";
import { dayLabel, hasConflict, transactionsSummary, transactionsView, txnAmount, txnLine } from "../lib/transactions-view.mjs";

// Fictional figures only: the synthetic seed ledger and made-up rows.
const NOW = Date.parse("2026-11-12T12:00:00-05:00");
const WEEK = "2026-11-09";

function hiddenSet(categories) {
  return new Set(categories.filter((item) => item.hidden).map((item) => item.slug));
}

function hide(slug) {
  return SEED_CATEGORIES.map((item) => (item.slug === slug ? { ...item, hidden: true } : { ...item }));
}

function page(categories = SEED_CATEGORIES) {
  const result = transactionsForWeek(SEED_TRANSACTIONS, NOW, WEEK, "", categories);
  assert.equal(result.status, 200);
  return result.body;
}

test("the week's spent headline is Spending's week total, and the count is Overview's", () => {
  const body = page();
  const view = transactionsView(body.rows, new Set(), body.today);
  const spending = weekSplit(categoriesSnapshot(SEED_TRANSACTIONS, NOW, "week", defaultCaps(), SEED_CATEGORIES, false, WEEK));
  assert.ok(view.spentCents > 0);
  assert.equal(view.spentCents, spending.totalCents);
  const over = overview(SEED_TRANSACTIONS, NOW, WEEK, "1W", defaultCaps(), { categories: SEED_CATEGORIES });
  assert.equal(over.status, 200);
  assert.equal(view.count, over.body.recent.length);
  assert.equal(view.days.reduce((sum, day) => sum + day.rows.length, 0), view.count);
});

test("a hidden bucket stays out of the headline but its rows stay listed, and the line says so", () => {
  const categories = hide("dining-out");
  const body = page(categories);
  const all = transactionsView(body.rows, new Set(), body.today);
  const view = transactionsView(body.rows, hiddenSet(categories), body.today);
  const spending = weekSplit(categoriesSnapshot(SEED_TRANSACTIONS, NOW, "week", defaultCaps(), categories, false, WEEK));
  assert.ok(view.hiddenCents > 0);
  assert.equal(view.spentCents, spending.totalCents);
  assert.equal(view.spentCents + view.hiddenCents, all.spentCents);
  assert.equal(view.count, all.count);
  assert.match(transactionsSummary(view), /in hidden buckets, not counted$/);
  const dining = body.rows.find((row) => row.category === "dining-out");
  assert.match(txnLine(dining, hiddenSet(categories)), / · Hidden$/);
});

test("the week answer names hidden buckets, so the headline built from it alone matches Spending with a hidden bucket", () => {
  const categories = hide("groceries");
  const body = page(categories);
  assert.deepEqual(body.hidden, ["groceries"]);
  assert.deepEqual(page().hidden, []);
  const view = transactionsView(body.rows, new Set(body.hidden), body.today);
  assert.ok(view.hiddenCents > 0);
  const spending = weekSplit(categoriesSnapshot(SEED_TRANSACTIONS, NOW, "week", defaultCaps(), categories, false, WEEK));
  assert.equal(view.spentCents, spending.totalCents);
  // A day in the middle of the week answers with its Monday.
  assert.equal(transactionsForWeek(SEED_TRANSACTIONS, NOW, "2026-11-12", "", categories).body.weekStart, WEEK);
});

test("a refund alone in a hidden bucket is not named as hidden spending", () => {
  const rows = [
    { id: "a", payee: "Sample Cafe", amountCents: -1250, date: "2026-11-10", category: "dining-out", type: "expense", meta: "Tue Nov 10 · Dining Out" },
    { id: "r", payee: "Sample Return", amountCents: 400, date: "2026-11-10", category: "fun", type: "refund", meta: "Tue Nov 10 · Fun" },
  ];
  const view = transactionsView(rows, new Set(["fun"]), "2026-11-10");
  assert.equal(view.spentCents, 1250);
  assert.equal(view.hiddenCents, -400);
  assert.equal(transactionsSummary(view), "2 transactions");
});

test("income counts as in, transfers count nowhere, and a refund takes back from spent", () => {
  const rows = [
    { id: "a", payee: "Sample Cafe", amountCents: -1250, date: "2026-11-10", category: "dining-out", type: "expense", meta: "Tue Nov 10 · Dining Out" },
    { id: "b", payee: "Sample Payroll", amountCents: 50000, date: "2026-11-10", category: null, type: "income", meta: "Tue Nov 10 · Income" },
    { id: "c", payee: "Sample Move", amountCents: -20000, date: "2026-11-11", category: null, type: "transfer", meta: "Wed Nov 11 · Transfer" },
    { id: "d", payee: "Sample Return", amountCents: 250, date: "2026-11-11", category: "dining-out", type: "refund", meta: "Wed Nov 11 · Dining Out" },
  ];
  const view = transactionsView(rows, new Set(), "2026-11-11");
  assert.equal(view.spentCents, 1000);
  assert.equal(view.inCents, 50000);
  assert.equal(transactionsSummary(view), "4 transactions · $500 in");
  assert.deepEqual(view.days.map((day) => [day.date, day.label, day.rows.map((row) => row.id)]), [
    ["2026-11-11", "Today", ["c", "d"]],
    ["2026-11-10", "Yesterday", ["a", "b"]],
  ]);
  assert.equal(txnLine(rows[0]), "Dining Out");
  assert.equal(txnLine(rows[1]), "Income");
  assert.equal(txnLine(rows[2]), "Transfer");
  assert.equal(txnLine(rows[3]), "Refund · Dining Out");
  assert.equal(txnAmount(-1250), "−$12.50");
  assert.equal(txnAmount(50000), "+$500.00");
  assert.equal(txnAmount(235000), "+$2,350.00");
  assert.equal(transactionsSummary(transactionsView([rows[0]])), "1 transaction");
});

test("a corrected row says Corrected; a Ledger conflict says Ledger updated", () => {
  const base = { id: "x", payee: "Sample Fuel", amountCents: -2218, date: "2026-11-09", category: "transport", type: "expense", meta: "Mon Nov 9 · Gas & Transport" };
  const value = { amountCents: -2218, category: "shopping" };
  assert.equal(txnLine({ ...base, corrected: true, original: value, correction: value, latest: null }), "Gas & Transport · Corrected");
  const conflict = { ...base, corrected: true, original: value, correction: value, latest: { amountCents: -2418, category: "shopping" } };
  assert.equal(hasConflict(conflict), true);
  assert.equal(txnLine(conflict), "Gas & Transport · Corrected · Ledger updated");
  assert.equal(txnLine({ ...base, meta: "Mon Nov 9 · Uncategorized", category: null }), "Uncategorized");
});

test("day labels read as dates past yesterday", () => {
  assert.equal(dayLabel("2026-11-09", "2026-11-12"), "Mon, Nov 9");
  assert.equal(dayLabel("2026-11-12", "2026-11-12"), "Today");
  assert.equal(dayLabel("2026-11-30", "2026-12-01"), "Yesterday");
  assert.equal(dayLabel("2026-11-09"), "Mon, Nov 9");
});

test("Activity keeps one row style and its colors from the bucket helpers, and the sheet holds every fix", () => {
  const source = readFileSync(new URL("../components/FinanceTransactions.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(source, /CategoryMark/);
  assert.doesNotMatch(source, /#[0-9A-Fa-f]{6}/);
  assert.match(source, /useSkeletonPhase\(/);
  // Rows are the design system's ListRow; bucket colors and icons come from lib/now.mjs, as on Now and the deck.
  assert.match(source, /<ListRow/);
  assert.match(source, /bucketColors\(buckets\.map/);
  assert.match(source, /<WeekBars /);
  assert.match(source, /<SortCard /);
  // The hidden set comes with the window's own read, never from a separate read that could be late or fail.
  assert.match(source, /hidden: Array\.isArray\(first\.hidden\) \? first\.hidden : \[\]/);
  for (const id of ["txn-payee", "txn-amount", "txn-date", "txn-tags", "txn-note"]) assert.match(source, new RegExp(`id="${id}"`));
  assert.match(source, /Latest Ledger import/);
  assert.match(source, /<ConfirmDialog\s+title="Reset to Ledger\?"/);
  assert.match(source, /<ConfirmDialog\s+title="Stop recurring\?"/);
  // Saving counts as sorting.
  assert.match(source, /\.\.\.\(sorting \? \{ reviewed: true \} : \{\}\)/);
});

test("the category screen's Edit caps link opens Spending's week with the caps sheet", () => {
  const source = readFileSync(new URL("../components/FinanceCategory.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(source, /\/finance\/caps\?/);
  assert.match(source, /capsPath\(\{ asOf: search\.get\("asOf"\) \|\| "", week: /);
  assert.equal(capsPath({ asOf: "2026-11-12T12:00:00-05:00", week: WEEK }), "/finance/spending?period=week&week=2026-11-09&asOf=2026-11-12T12%3A00%3A00-05%3A00&edit=caps");
});
