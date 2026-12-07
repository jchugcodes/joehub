import assert from "node:assert/strict";
import test from "node:test";
import { categoryView, nameKey, patchTransaction, SEED_TRANSACTIONS, transactionsByName } from "../lib/finance.mjs";
import { historyRowHref, historyView, shiftMonth } from "../lib/history-view.mjs";

// Fixtures are November 2026 (fictional). Wednesday Nov 11, midday Detroit.
const NOW = Date.parse("2026-11-11T16:00:00.000Z");

function by(rows, name) {
  const result = transactionsByName(rows, NOW, name);
  assert.equal(result.status, 200);
  return result.body;
}

test("matching: trimmed, spaces collapsed, case ignored, renames applied, and nothing fuzzier", () => {
  assert.equal(nameKey("  Joe's   PIZZA "), nameKey("joe's pizza"));
  const pizza = by(SEED_TRANSACTIONS, " joe's  pizza ");
  assert.deepEqual(pizza.rows.map((row) => row.id), ["fin-pizza", "fin-pizza-7"]);
  assert.equal(pizza.name, "Joe's Pizza");
  // A different name that merely contains it is not the same name.
  assert.equal(pizza.rows.some((row) => row.id === "fin-refund"), false);

  // A rename moves the row to its new name and out of the old one.
  const renamed = patchTransaction(SEED_TRANSACTIONS, "fin-pizza-7", { payee: "Slice House" }, NOW);
  assert.equal(renamed.status, 200);
  assert.deepEqual(by(renamed.rows, "Joe's Pizza").rows.map((row) => row.id), ["fin-pizza"]);
  assert.deepEqual(by(renamed.rows, "slice house").rows.map((row) => row.id), ["fin-pizza-7"]);
});

test("a missing name is refused and an unknown name is empty", () => {
  assert.equal(transactionsByName(SEED_TRANSACTIONS, NOW, "   ").status, 400);
  const none = by(SEED_TRANSACTIONS, "No Such Place");
  assert.deepEqual(none.rows, []);
  const view = historyView(none.rows, new Set(none.hidden), none.today);
  assert.equal(view.leadCents, 0);
  assert.equal(view.count, 0);
  assert.equal(view.months.length, 0);
});

test("lead and chart: recorded spending only, empty months are zero, excluded rows are listed but not counted", () => {
  const body = by(SEED_TRANSACTIONS, "Sweetgreen");
  const view = historyView(body.rows, new Set(body.hidden), body.today);
  assert.equal(view.leadCents, 2860 + 2800);
  assert.equal(view.count, 2);
  assert.equal(view.chart.length, 12);
  assert.equal(view.chart[11].key, "2026-11");
  assert.equal(view.chart[11].spentCents, 5660);
  assert.equal(view.chart[0].key, "2025-12");
  assert.deepEqual(view.chart.slice(0, 11).map((item) => item.spentCents), Array(11).fill(0));
  assert.equal(view.months.length, 1);
  assert.equal(view.months[0].label, "Nov 2026");
  assert.deepEqual(view.months[0].rows.map((row) => row.id), ["fin-sweetgreen", "fin-sweetgreen-8"]);

  const excluded = patchTransaction(SEED_TRANSACTIONS, "fin-sweetgreen", { excluded: true }, NOW);
  const after = by(excluded.rows, "Sweetgreen");
  const next = historyView(after.rows, new Set(after.hidden), after.today);
  assert.equal(next.count, 2, "the excluded row stays listed");
  assert.equal(next.leadCents, 2800);
  assert.equal(next.chart[11].spentCents, 2800);
  assert.equal(next.months[0].rows.length, 2);
});

test("older rows are listed but only the last 12 months count; refunds reduce the figure; income is not spending", () => {
  const rows = [
    { id: "a", payee: "X", date: "2026-11-02", type: "expense", amountCents: -1000, category: "other" },
    { id: "b", payee: "X", date: "2026-11-20", type: "refund", amountCents: 400, category: "other" },
    { id: "c", payee: "X", date: "2025-12-01", type: "expense", amountCents: -700, category: "other" },
    { id: "d", payee: "X", date: "2025-11-30", type: "expense", amountCents: -9000, category: "other" },
    { id: "e", payee: "X", date: "2026-05-05", type: "income", amountCents: 5000, category: null },
  ];
  const view = historyView(rows, new Set(), "2026-11-25");
  assert.equal(view.leadCents, 1000 - 400 + 700);
  assert.equal(view.chart[0].key, "2025-12");
  assert.equal(view.chart.find((item) => item.key === "2026-05").spentCents, 0);
  assert.equal(view.months.at(-1).key, "2025-11");
  assert.equal(view.months.at(-1).spentCents, 9000);
});

test("hidden buckets stay out of the figure and months roll across years", () => {
  const rows = [
    { id: "a", payee: "X", date: "2026-11-02", type: "expense", amountCents: -1000, category: "secret" },
    { id: "b", payee: "X", date: "2026-11-03", type: "expense", amountCents: -250, category: "other" },
  ];
  assert.equal(historyView(rows, new Set(["secret"]), "2026-11-25").leadCents, 250);
  assert.equal(shiftMonth("2026-01", -1), "2025-12");
  assert.equal(shiftMonth("2026-11", -11), "2025-12");
});

test("a row opens its week on Transactions with its panel", () => {
  assert.equal(historyRowHref({ id: "fin-pizza", week: "2026-11-09" }, "2026-11-20T12:00:00-05:00"), "/finance/transactions?asOf=2026-11-20T12%3A00%3A00-05%3A00&week=2026-11-09&txn=fin-pizza");
});

test("Spending's week rows carry the excluded flag so the label can show", () => {
  const excluded = patchTransaction(SEED_TRANSACTIONS, "fin-pizza", { excluded: true }, NOW);
  const result = categoryView(excluded.rows, NOW, "2026-11-09", "dining-out");
  assert.equal(result.status, 200);
  assert.equal(result.body.rows.find((row) => row.id === "fin-pizza").excluded, true);
  assert.equal(result.body.rows.find((row) => row.id === "fin-deli").excluded, false);
});
