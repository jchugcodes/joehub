import assert from "node:assert/strict";
import test from "node:test";
import { matchesSearch, patchTransaction, SEARCH_LIMIT, searchKey, searchTransactions, SEED_TRANSACTIONS, transactionsForWeek } from "../lib/finance.mjs";

// Fixtures are November 2026 (fictional).
const NOW = Date.parse("2026-11-11T16:00:00.000Z");

function find(rows, filters) {
  const result = searchTransactions(rows, NOW, filters);
  assert.equal(result.status, 200);
  return result.body;
}

test("search matches the name, case ignored, across all time and newest first", () => {
  const body = find(SEED_TRANSACTIONS, { q: "  JOE'S   pizza " });
  // Unlike history by name, search finds names that contain the words, so the pizza refund is here too.
  assert.deepEqual(body.rows.map((row) => row.id).sort(), ["fin-pizza", "fin-pizza-7", "fin-refund"]);
  assert.equal(body.total, 3);
  assert.ok(body.rows.every((row, index) => index === 0 || body.rows[index - 1].date >= row.date));
});

test("a rename moves the match to the new name", () => {
  const renamed = patchTransaction(SEED_TRANSACTIONS, "fin-pizza-7", { payee: "Slice House" }, NOW);
  assert.deepEqual(find(renamed.rows, { q: "slice house" }).rows.map((row) => row.id), ["fin-pizza-7"]);
  assert.equal(find(renamed.rows, { q: "joe's pizza" }).rows.some((row) => row.id === "fin-pizza-7"), false);
});

test("note, tags and amount text match", () => {
  const edited = patchTransaction(SEED_TRANSACTIONS, "fin-pizza", { note: "Birthday dinner", tags: ["party", "friends"] }, NOW);
  assert.equal(edited.status, 200);
  assert.deepEqual(find(edited.rows, { q: "birthday" }).rows.map((row) => row.id), ["fin-pizza"]);
  assert.deepEqual(find(edited.rows, { q: "FRIENDS" }).rows.map((row) => row.id), ["fin-pizza"]);
  const cents = edited.rows.find((row) => row.id === "fin-pizza").amountCents;
  const text = (Math.abs(cents) / 100).toFixed(2);
  const hits = find(edited.rows, { q: `$${text}` }).rows.map((row) => row.id);
  assert.ok(hits.includes("fin-pizza"));
  // Every word must match: a word that is nowhere finds nothing.
  assert.equal(find(edited.rows, { q: "birthday zzzz" }).total, 0);
});

test("amounts match with a dollar sign and thousands commas", () => {
  assert.equal(searchKey("$1,234.50"), "1234.50");
  assert.equal(matchesSearch({ payee: "Rent", amountCents: -123450, tags: [] }, "$1,234.50"), true);
  assert.equal(matchesSearch({ payee: "Rent", amountCents: -123450, tags: [] }, "99.99"), false);
});

test("bucket and kind narrow the search, and they combine with text", () => {
  const dining = find(SEED_TRANSACTIONS, { bucket: "dining-out" });
  assert.ok(dining.total > 0);
  assert.ok(dining.rows.every((row) => row.category === "dining-out"));
  const income = find(SEED_TRANSACTIONS, { kind: "income" });
  assert.ok(income.rows.length > 0 && income.rows.every((row) => row.type === "income"));
  assert.equal(find(SEED_TRANSACTIONS, { q: "pizza", kind: "income" }).total, 0);
  const none = find(SEED_TRANSACTIONS, { bucket: "uncategorized", kind: "expense" });
  assert.ok(none.rows.every((row) => !row.category));
  assert.equal(searchTransactions(SEED_TRANSACTIONS, NOW, { kind: "bogus" }).status, 400);
});

test("a bucket narrows to spending rows, the same rule as Activity's chips", () => {
  const rows = [
    { id: "x1", payee: "Corner Cafe", date: "2026-11-02", type: "expense", amountCents: -900, category: null },
    { id: "x2", payee: "Corner Cafe refund", date: "2026-11-03", type: "refund", amountCents: 400, category: null },
    { id: "x3", payee: "Payroll", date: "2026-11-04", type: "income", amountCents: 150000, category: null },
    { id: "x4", payee: "To savings", date: "2026-11-05", type: "transfer", amountCents: -5000, category: null },
  ];
  const none = find(rows, { bucket: "uncategorized" });
  assert.deepEqual(none.rows.map((row) => row.id).sort(), ["x1", "x2"]);
  assert.equal(none.total, 2);
});

test("no match is an empty list, and the result is capped but still counted", () => {
  const empty = find(SEED_TRANSACTIONS, { q: "no such thing" });
  assert.deepEqual(empty.rows, []);
  assert.equal(empty.total, 0);
  const many = Array.from({ length: SEARCH_LIMIT + 25 }, (_, index) => ({ id: `r${index}`, payee: "Coffee", date: "2026-11-02", type: "expense", amountCents: -300, category: "dining-out" }));
  const body = find(many, { q: "coffee" });
  assert.equal(body.rows.length, SEARCH_LIMIT);
  assert.equal(body.total, SEARCH_LIMIT + 25);
});

test("transactionsForWeek goes to search only when a filter is set", () => {
  const week = transactionsForWeek(SEED_TRANSACTIONS, NOW, "2026-11-09", "", undefined, "", { q: "", bucket: "", kind: "" });
  assert.equal(week.body.weekStart, "2026-11-09");
  const searched = transactionsForWeek(SEED_TRANSACTIONS, NOW, "", "", undefined, "", { q: "pizza", bucket: "", kind: "" });
  assert.equal(searched.body.weekStart, undefined);
  assert.ok(searched.body.total >= 2);
});
