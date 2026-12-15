import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@libsql/client";
import { forgetAccount, installMemoryFinance, moveAccountRefs, removeAccount, routeGoneTransactions, skipGoneBalances } from "../lib/finance.mjs";
import { createRuntime } from "../lib/store.mjs";
import { createUpstashStore } from "../lib/store-upstash.mjs";
import { migrateLibsql } from "../scripts/libsql-migrate.mjs";
import { startFakeUpstash } from "./support/fakes.mjs";

// Fictional accounts only: a Plaid re-link leaves an old copy and a new copy of one checking account.
const NOW = Date.parse("2026-11-11T11:42:00.000Z");
const SEEDED = { NODE_ENV: "production" };
const OLD = "acct-plaid-old-sample";
const NEW = "acct-plaid-new-sample";

function balance(plaidId, balanceCents = 12_300) {
  return { plaidId, name: "Sample checking", type: "checking", institution: "Example Bank", mask: "0042", balanceCents, balanceAsOf: NOW };
}

function spend(plaidId, accountId) {
  return { plaidId, replaces: null, payee: "Example Cafe", date: "2026-11-10", cents: 450, moneyIn: false, category: null, accountId, pending: false, transfer: false };
}

test("removeAccount: any account can go; one with transactions needs another account to take them", () => {
  const accounts = [
    { id: OLD, source: "ledger", name: "Old" },
    { id: NEW, source: "ledger", name: "New" },
    { id: "acct-1-1", source: "manual", name: "Jar" },
  ];
  const rows = [{ id: "fin-1", accountId: OLD }, { id: "fin-2", accountId: OLD }];
  const blocked = removeAccount(accounts, OLD, rows);
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.field, "moveTo");
  assert.equal(blocked.body.transactions, 2);
  assert.match(blocked.body.detail, /2 transactions/);
  assert.equal(removeAccount(accounts, OLD, rows, OLD).status, 400, "not into itself");
  assert.equal(removeAccount(accounts, OLD, rows, "acct-missing").status, 400, "not into an account that isn't here");
  const moved = removeAccount(accounts, OLD, rows, NEW);
  assert.equal(moved.status, 200);
  assert.deepEqual(moved.body, { deleted: true, id: OLD, moved: 2, moveTo: NEW });
  assert.equal(moved.ledger, true);
  assert.equal(moved.target, NEW);
  assert.deepEqual(moved.accounts.map((account) => account.id), [NEW, "acct-1-1"]);
  const empty = removeAccount(accounts, "acct-1-1", rows);
  assert.equal(empty.status, 200, "no transactions, no move needed");
  assert.equal(empty.ledger, false);
  assert.equal(removeAccount(accounts, "nope", rows).status, 404);
});

test("moveAccountRefs points transactions, bills and income at the new account and leaves the rest", () => {
  const refs = {
    rows: [{ id: "fin-1", accountId: OLD }, { id: "fin-2", accountId: "acct-other" }],
    bills: [{ id: "bill-1", accountId: OLD }],
    income: [{ id: "inc-1", accountId: "acct-other" }],
  };
  const moved = moveAccountRefs(refs, OLD, NEW, NOW);
  assert.deepEqual(moved.rows.map((row) => row.accountId), [NEW, "acct-other"]);
  assert.equal(moved.bills[0].accountId, NEW);
  assert.equal(moved.income, refs.income, "untouched list stays the same object");
  assert.equal(moveAccountRefs(refs, OLD, "", NOW).rows, refs.rows, "no target, no change");
});

test("the gone list keeps Ledger from adding a deleted account back and reroutes its transactions", () => {
  const gone = forgetAccount(null, OLD, NEW, true);
  assert.deepEqual(gone, { [OLD]: NEW });
  assert.deepEqual(skipGoneBalances([balance("old-sample"), balance("new-sample")], gone).map((item) => item.plaidId), ["new-sample"]);
  assert.deepEqual(routeGoneTransactions([spend("t1", OLD), spend("t2", NEW)], gone).map((item) => item.accountId), [NEW, NEW]);
  // Deleting the new copy later (into a manual account) carries the old entry along.
  const later = forgetAccount(gone, NEW, "acct-1-1", true);
  assert.deepEqual(later, { [OLD]: "acct-1-1", [NEW]: "acct-1-1" });
  // A deleted Ledger account with nothing to move: its transactions are dropped.
  assert.deepEqual(routeGoneTransactions([spend("t3", "acct-plaid-x")], { "acct-plaid-x": "" }), []);
  // Deleting a manual account that nothing points at leaves the list as it was.
  assert.equal(forgetAccount(gone, "acct-1-1", "", false), gone);
});

async function journey(store, label) {
  assert.equal((await store.financeLedgerBalances([balance("old-sample"), balance("new-sample")], NOW)).status, 200, label);
  assert.equal((await store.financeLedgerTransactions([spend("t1", OLD)], NOW)).status, 200, label);
  const ids = async () => (await store.financeAccounts(NOW)).accounts.map((account) => account.id);
  assert.ok((await ids()).includes(OLD) && (await ids()).includes(NEW), `${label}: both copies show`);

  const blocked = await store.financeDeleteAccount(OLD, "", NOW);
  assert.equal(blocked.status, 409, `${label}: a Ledger account with transactions asks where they go`);
  assert.equal(blocked.body.transactions, 1);
  assert.ok((await ids()).includes(OLD), `${label}: nothing changed`);

  const deleted = await store.financeDeleteAccount(OLD, NEW, NOW);
  assert.equal(deleted.status, 200, label);
  assert.equal(deleted.body.moved, 1);
  assert.equal((await ids()).includes(OLD), false, `${label}: the old copy is gone`);
  const rows = await store.financeRows();
  assert.equal(rows.find((row) => row.sourceId === "plaid:t1").accountId, NEW, `${label}: its transaction moved`);

  // Ledger's next pull still sends the old account and a transaction for it.
  await store.financeLedgerBalances([balance("old-sample", 99_900), balance("new-sample")], NOW + 1000);
  assert.equal((await ids()).includes(OLD), false, `${label}: Ledger doesn't add it back`);
  const pulled = await store.financeLedgerTransactions([spend("t2", OLD)], NOW + 1000);
  assert.equal(pulled.status, 200, `${label}: the pull is not refused`);
  assert.equal((await store.financeRows()).find((row) => row.sourceId === "plaid:t2").accountId, NEW, `${label}: it lands on the account that took the rows`);
}

test("memory store: delete a duplicate Ledger account and move its transactions", async () => {
  await journey(installMemoryFinance({}), "memory");
});

test("upstash store: delete a duplicate Ledger account and move its transactions", async () => {
  const fake = await startFakeUpstash();
  try {
    await journey(createUpstashStore({ url: fake.url, token: fake.token, env: SEEDED }), "upstash");
  } finally {
    fake.stop();
  }
});

test("libsql store: delete a duplicate Ledger account and move its transactions", async () => {
  const fake = await startFakeUpstash();
  const client = createClient({ url: ":memory:" });
  await migrateLibsql({ client, url: ":memory:", test: true });
  try {
    const env = { ...SEEDED, UPSTASH_REDIS_REST_URL: fake.url, UPSTASH_REDIS_REST_TOKEN: fake.token, JOEHUB_BACKEND_FINANCE: "sqlite", JOEHUB_LIBSQL_URL: "libsql://example.turso.io" };
    await journey(createRuntime(env, { financeClient: client }).store, "libsql");
  } finally {
    client.close();
    fake.stop();
  }
});
