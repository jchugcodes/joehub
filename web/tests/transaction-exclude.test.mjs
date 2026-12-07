import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@libsql/client";
import { createBill, deleteBill, SEED_BILLS } from "../lib/bills.mjs";
import { nextAutopay } from "../lib/bills-view.mjs";
import { installMemoryFinance, patchTransaction, SEED_TRANSACTIONS, spendCents } from "../lib/finance.mjs";
import { createRuntime } from "../lib/store.mjs";
import { transactionsView, txnLine } from "../lib/transactions-view.mjs";
import { migrateLibsql } from "../scripts/libsql-migrate.mjs";
import { startFakeUpstash } from "./support/fakes.mjs";

// Fixtures are November 2026 (fictional). Wednesday Nov 11, midday Detroit.
const NOW = Date.parse("2026-11-11T16:00:00.000Z");
const PIZZA = 3240; // fin-pizza: a Dining Out expense on Nov 10, this week and this month.

test("exclude is an annotation: no correction, the row stays, and it adds nothing to spending", () => {
  const result = patchTransaction(SEED_TRANSACTIONS, "fin-pizza", { excluded: true }, NOW);
  assert.equal(result.status, 200);
  assert.equal(result.body.excluded, true);
  assert.equal(result.body.corrected, false);
  const row = result.rows.find((item) => item.id === "fin-pizza");
  assert.equal(row.excluded, true);
  assert.equal(row.amountCents, -PIZZA);
  assert.equal(spendCents(row), 0);
  assert.equal(result.rows.length, SEED_TRANSACTIONS.length);
  assert.match(txnLine(result.body), /· Excluded$/);

  // Other edits keep it; false clears it.
  const renamed = patchTransaction(result.rows, "fin-pizza", { note: "Sample shared dinner" }, NOW);
  assert.equal(renamed.body.excluded, true);
  const back = patchTransaction(renamed.rows, "fin-pizza", { excluded: false }, NOW);
  assert.equal(back.body.excluded, false);
  assert.equal("excluded" in back.rows.find((item) => item.id === "fin-pizza"), false);
  assert.equal(spendCents(back.rows.find((item) => item.id === "fin-pizza")), PIZZA);
});

test("a bad exclude value is refused and changes nothing", () => {
  const result = patchTransaction(SEED_TRANSACTIONS, "fin-pizza", { excluded: "yes", note: "kept out" }, NOW);
  assert.equal(result.status, 400);
  assert.equal(result.body.field, "excluded");
  assert.equal(result.rows, SEED_TRANSACTIONS);
});

/** Every spending figure Joe can see for this week and month. */
async function totals(store) {
  const week = await store.financeTransactions(NOW, "2026-11-09");
  const rows = week.body.rows;
  const view = transactionsView(rows, new Set(week.body.hidden || []), week.body.today);
  const spendingWeek = await store.financeCategories(NOW, "week");
  const month = await store.financeSpendingMonth(NOW);
  const buckets = await store.financeBuckets(NOW);
  const overview = (await store.financeOverview(NOW, "", "1M", NOW)).body;
  const dining = (list) => list.find((item) => item.slug === "dining-out").spentCents;
  const monthBody = month.body || month;
  return {
    transactionsHeadline: view.spentCents,
    spendingWeek: spendingWeek.spentCents,
    spendingWeekCapped: spendingWeek.cappedSpentCents,
    spendingWeekBucket: dining(spendingWeek.categories),
    spendingMonth: monthBody.spentCents,
    spendingMonthBucket: dining(monthBody.categories),
    monthListSum: monthBody.transactions.reduce((sum, row) => sum + spendCents(row), 0),
    buckets: dining(buckets.buckets),
    overviewMonth: overview.month.spentCents,
    overviewSpentCard: overview.metrics.cards.find((card) => card.key === "spent").valueCents,
    overviewCaps: dining(overview.caps),
    listed: rows.some((row) => row.id === "fin-pizza" && row.excluded === true),
  };
}

async function excludeDrop(store) {
  const before = await totals(store);
  const saved = await store.financePatchTransaction("fin-pizza", { excluded: true }, NOW);
  assert.equal(saved.status, 200);
  const after = await totals(store);
  const again = await store.financePatchTransaction("fin-pizza", { excluded: false }, NOW);
  assert.equal(again.status, 200);
  const restored = await totals(store);
  return { before, after, restored };
}

function assertDrop({ before, after, restored }) {
  // The month list keeps listing the row: only its contribution drops.
  for (const key of Object.keys(before)) {
    if (key === "listed") continue;
    assert.equal(before[key] - after[key], PIZZA, `${key} drops by the excluded row`);
  }
  assert.equal(after.listed, true, "the excluded row stays in the Transactions list");
  assert.equal(after.transactionsHeadline, after.spendingWeek, "Transactions headline matches Spending's week");
  assert.equal(after.overviewMonth, after.overviewSpentCard, "Overview's spent row and card agree");
  assert.equal(after.monthListSum, after.spendingMonth, "Spending month rows add up to its headline");
  const { listed, ...rest } = restored;
  const { listed: wasListed, ...original } = before;
  assert.deepEqual(rest, original, "un-excluding restores every total");
  assert.equal(listed, false);
  assert.equal(wasListed, false);
}

test("excluding a transaction drops it from every spending total, alike, on the memory store", async () => {
  assertDrop(await excludeDrop(installMemoryFinance({})));
});

test("exclude and the recurring bill link hold on upstash and libsql alike", async () => {
  const fake = await startFakeUpstash();
  const client = createClient({ url: ":memory:" });
  await migrateLibsql({ client, url: ":memory:", test: true });
  const env = { NODE_ENV: "production" };
  const upstash = createRuntime({ ...env, UPSTASH_REDIS_REST_URL: fake.url, UPSTASH_REDIS_REST_TOKEN: fake.token });
  const sqlite = createRuntime({ ...env, JOEHUB_BACKEND_FINANCE: "sqlite", JOEHUB_LIBSQL_URL: "libsql://example.turso.io" }, { financeClient: client });
  try {
    const results = [];
    for (const store of [upstash.store, sqlite.store]) {
      const drop = await excludeDrop(store);
      assertDrop(drop);
      await store.financePatchTransaction("fin-pizza", { excluded: true }, NOW);
      const read = await store.financeTransaction("fin-pizza");
      const made = await store.financeCreateBill({ name: "Sample pizza club", amountCents: PIZZA, dueDate: "2026-12-10", recurrence: "monthly", category: "dining-out", accountId: "acct-checking", txnId: "fin-pizza" }, NOW);
      const twice = await store.financeCreateBill({ name: "Sample pizza club", amountCents: PIZZA, dueDate: "2026-12-10", recurrence: "monthly", accountId: "acct-checking", txnId: "fin-pizza" }, NOW);
      const listed = (await store.financeBills(NOW)).bills.find((bill) => bill.txnId === "fin-pizza");
      const removed = await store.financeDeleteBill(made.body.id);
      const gone = (await store.financeBills(NOW)).bills.some((bill) => bill.txnId === "fin-pizza");
      results.push({
        excluded: read.body.excluded,
        corrected: read.body.corrected,
        made: made.status,
        twice: [twice.status, twice.body.field],
        listed: listed && { name: listed.name, dueDate: listed.dueDate, recurrence: listed.recurrence },
        removed: removed.status,
        gone,
      });
    }
    assert.deepEqual(results[1], results[0]);
    assert.deepEqual(results[0], {
      excluded: true,
      corrected: false,
      made: 201,
      twice: [400, "txnId"],
      listed: { name: "Sample pizza club", dueDate: "2026-12-10", recurrence: "monthly" },
      removed: 200,
      gone: false,
    });
  } finally {
    fake.stop();
    client.close();
  }
});

test("a bill made from a transaction carries its id, once, and deleting it unlinks", () => {
  const accounts = [{ id: "acct-checking", name: "Example checking", type: "checking" }];
  const body = { name: "Sample gym (example)", amountCents: 2500, dueDate: "2026-11-10", recurrence: "monthly", accountId: "acct-checking", txnId: "fin-gym" };
  const made = createBill(SEED_BILLS, accounts, body, NOW);
  assert.equal(made.status, 201);
  assert.equal(made.body.txnId, "fin-gym");
  const dupe = createBill(made.bills, accounts, body, NOW, 2);
  assert.equal(dupe.status, 400);
  assert.equal(dupe.body.field, "txnId");
  assert.equal(dupe.bills, made.bills);
  assert.equal(createBill(SEED_BILLS, accounts, { ...body, txnId: "bad id!" }, NOW).body.field, "txnId");
  // Plain bills from Bills' Add carry no link.
  assert.equal(createBill(SEED_BILLS, accounts, { ...body, txnId: undefined }, NOW).body.txnId, null);
  const removed = deleteBill(made.bills, made.body.id);
  assert.equal(removed.bills.some((bill) => bill.txnId === "fin-gym"), false);
  // The next autopay steps forward from the transaction's day.
  assert.equal(nextAutopay({ dueDate: "2026-11-10", recurrence: "monthly" }, "2026-11-11"), "2026-12-10");
  assert.equal(nextAutopay({ dueDate: "2026-11-10", recurrence: "weekly" }, "2026-11-11"), "2026-11-17");
  assert.equal(nextAutopay({ dueDate: "2026-11-10", recurrence: "yearly" }, "2026-11-11"), "2027-11-10");
});
