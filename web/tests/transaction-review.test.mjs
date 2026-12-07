import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@libsql/client";
import { installMemoryFinance, patchTransaction, reviewQueue, SEED_TRANSACTIONS } from "../lib/finance.mjs";
import { createRuntime } from "../lib/store.mjs";
import { migrateLibsql } from "../scripts/libsql-migrate.mjs";
import { startFakeUpstash } from "./support/fakes.mjs";

// Fixtures are November 2026 (fictional). Friday Nov 20, midday Detroit.
const NOW = Date.parse("2026-11-20T17:00:00.000Z");
const ids = (result) => result.body.rows.map((row) => row.id);

test("the queue holds unreviewed Ledger rows from the last 30 days, newest first", () => {
  const queue = reviewQueue(SEED_TRANSACTIONS, NOW);
  assert.equal(queue.body.count, 2);
  assert.deepEqual(ids(queue).sort(), ["fin-payroll", "fin-shell"]);
  // Rows Joe entered himself are not queued; neither are rows older than 30 days.
  const old = reviewQueue(SEED_TRANSACTIONS, Date.parse("2027-01-20T17:00:00.000Z"));
  assert.equal(old.body.count, 0);
});

test("reviewed is an annotation: it leaves the queue, never corrects, and undo brings it back", () => {
  const marked = patchTransaction(SEED_TRANSACTIONS, "fin-payroll", { reviewed: true }, NOW);
  assert.equal(marked.status, 200);
  assert.equal(marked.body.reviewed, true);
  assert.equal(marked.body.corrected, false);
  const row = marked.rows.find((item) => item.id === "fin-payroll");
  assert.equal(row.reviewed, true);
  assert.equal(row.amountCents, SEED_TRANSACTIONS.find((item) => item.id === "fin-payroll").amountCents);
  assert.deepEqual(ids(reviewQueue(marked.rows, NOW)), ["fin-shell"]);

  // Other edits keep it.
  const noted = patchTransaction(marked.rows, "fin-payroll", { note: "Sample note" }, NOW);
  assert.equal(noted.body.reviewed, true);

  const undone = patchTransaction(noted.rows, "fin-payroll", { reviewed: false }, NOW);
  assert.equal(undone.body.reviewed, false);
  assert.equal("reviewed" in undone.rows.find((item) => item.id === "fin-payroll"), false);
  assert.equal(reviewQueue(undone.rows, NOW).body.count, 2);
});

test("a fix that also marks reviewed is a correction and leaves the queue; a bad value changes nothing", () => {
  const fixed = patchTransaction(SEED_TRANSACTIONS, "fin-shell", { category: "shopping", reviewed: true }, NOW);
  assert.equal(fixed.status, 200);
  assert.equal(fixed.body.corrected, true);
  assert.equal(fixed.body.reviewed, true);
  assert.deepEqual(ids(reviewQueue(fixed.rows, NOW)), ["fin-payroll"]);

  const bad = patchTransaction(SEED_TRANSACTIONS, "fin-payroll", { reviewed: "yes" }, NOW);
  assert.equal(bad.status, 400);
  assert.equal(bad.body.field, "reviewed");
  assert.equal(bad.rows, SEED_TRANSACTIONS);
});

async function roundTrip(store) {
  const before = await store.financeTransactions(NOW, "", "", "", { review: true });
  assert.equal(before.body.count, 2);
  const saved = await store.financePatchTransaction("fin-payroll", { reviewed: true }, NOW);
  assert.equal(saved.status, 200);
  const after = await store.financeTransactions(NOW, "", "", "", { review: true });
  const read = await store.financeTransaction("fin-payroll");
  const undone = await store.financePatchTransaction("fin-payroll", { reviewed: false }, NOW);
  const again = await store.financeTransactions(NOW, "", "", "", { review: true });
  return { after: ids(after), count: after.body.count, reviewed: read.body.reviewed, undone: undone.status, again: again.body.count };
}

test("reviewed holds after a reload on memory, upstash and libsql alike", async () => {
  const fake = await startFakeUpstash();
  const client = createClient({ url: ":memory:" });
  await migrateLibsql({ client, url: ":memory:", test: true });
  const env = { NODE_ENV: "production" };
  const upstash = createRuntime({ ...env, UPSTASH_REDIS_REST_URL: fake.url, UPSTASH_REDIS_REST_TOKEN: fake.token });
  const sqlite = createRuntime({ ...env, JOEHUB_BACKEND_FINANCE: "sqlite", JOEHUB_LIBSQL_URL: "libsql://example.turso.io" }, { financeClient: client });
  try {
    const results = [];
    for (const store of [installMemoryFinance({}), upstash.store, sqlite.store]) results.push(await roundTrip(store));
    assert.deepEqual(results[1], results[0]);
    assert.deepEqual(results[2], results[0]);
    assert.deepEqual(results[0], { after: ["fin-shell"], count: 1, reviewed: true, undone: 200, again: 2 });
  } finally {
    fake.stop();
    client.close();
  }
});
