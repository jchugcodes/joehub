import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@libsql/client";
import { installMemoryFinance, saveLedgerTransactions } from "../lib/finance.mjs";
import { dollarsToCents, handleMcp, MCP_ROLE_TOOLS, SAVE_TRANSACTIONS_CAP } from "../lib/mcp.mjs";
import { createRuntime } from "../lib/store.mjs";
import { createUpstashStore } from "../lib/store-upstash.mjs";
import { mintRoleToken } from "../scripts/ingest-token.mjs";
import { migrateLibsql } from "../scripts/libsql-migrate.mjs";
import { startFakeUpstash } from "./support/fakes.mjs";

// MB: Ledger writes finance through the connector. Every name, id and amount here is made up.

const NOW = Date.parse("2026-12-10T15:00:00.000Z");
const LATER = NOW + 60 * 60 * 1000;

const CHECKING = { id: "plaidAcctChk001", name: "Sample checking", type: "depository", institution: "Example Bank", mask: "0042", balance: 1234.56 };
const CARD = { id: "plaidAcctCard01", name: "Sample card", type: "credit", balance: 210.4 };

function txn(id, extra = {}) {
  return { id, accountId: CHECKING.id, date: "2026-12-08", name: "Sample Market", amount: 12.34, ...extra };
}

async function setup() {
  const client = createClient({ url: ":memory:" });
  await migrateLibsql({ client, url: ":memory:", test: true });
  const ledger = await mintRoleToken(client, "finance-writer", "Ledger", new Date(NOW));
  const cato = await mintRoleToken(client, "task-writer", "Cato", new Date(NOW));
  const env = { JOEHUB_BACKEND_FINANCE: "sqlite", JOEHUB_LIBSQL_URL: "libsql://example.turso.io" };
  const store = createRuntime(env, { financeClient: client }).store;
  return { client, ledger, cato, store, env };
}

let nextId = 1;

async function rpc(ctx, method, params, { token = ctx.ledger, now = NOW } = {}) {
  const headers = new Headers({ "content-type": "application/json", authorization: `Bearer ${token}` });
  return handleMcp({
    rawBody: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
    headers,
    env: ctx.env,
    now,
    client: ctx.client,
    financeStore: ctx.store,
  });
}

async function call(ctx, name, args, options = {}) {
  const result = await rpc(ctx, "tools/call", { name, arguments: args }, options);
  assert.equal(result.status, 200);
  return result.body.result;
}

function payload(result) {
  const text = result.content[0].text;
  return JSON.parse(text.slice(text.indexOf("\n") + 1));
}

async function rows(store) {
  return (await store.financeBundle()).transactions;
}

async function row(store, plaidId) {
  return (await rows(store)).find((item) => item.sourceId === `plaid:${plaidId}`);
}

test("the finance-writer role sees only its tools and Cato can't call them", async () => {
  const ctx = await setup();
  try {
    assert.deepEqual(MCP_ROLE_TOOLS["finance-writer"], ["save_transactions", "save_balances", "get_balances", "list_transactions", "list_records", "save_records"]);
    const listed = await rpc(ctx, "tools/list", {});
    assert.deepEqual(listed.body.result.tools.map((tool) => tool.name), ["save_transactions", "save_balances", "get_balances", "list_transactions", "list_records", "save_records"]);
    const cato = await call(ctx, "save_transactions", { transactions: [txn("t-cato")] }, { token: ctx.cato });
    assert.equal(cato.isError, true);
    assert.equal(cato.content[0].text, "not allowed");
    const ledgerOnTasks = await call(ctx, "add_task", { title: "Nope", sourceId: "x" });
    assert.equal(ledgerOnTasks.isError, true);
    assert.equal(ledgerOnTasks.content[0].text, "not allowed");
  } finally {
    ctx.client.close();
  }
});

test("save_balances adds Ledger accounts, updates them by Plaid id, and leaves manual accounts alone", async () => {
  const ctx = await setup();
  try {
    const cashBefore = (await ctx.store.financeAccount("acct-cash", NOW)).body;
    const first = await call(ctx, "save_balances", { accounts: [CHECKING, CARD] });
    assert.equal(first.isError, undefined);
    assert.deepEqual(payload(first), { added: 2, updated: 0, unchanged: 0 });
    assert.match(first.content[0].text, /^Saved accounts: 2 added/);
    const checking = (await ctx.store.financeAccount("acct-plaid-plaidAcctChk001", NOW)).body;
    assert.equal(checking.source, "ledger");
    assert.equal(checking.type, "checking");
    assert.equal(checking.balanceCents, 123_456);
    assert.equal(checking.mask, "0042");
    assert.equal(checking.institution, "Example Bank");
    const card = (await ctx.store.financeAccount("acct-plaid-plaidAcctCard01", NOW)).body;
    assert.equal(card.type, "credit card");
    assert.equal(card.balanceCents, 21_040);

    const again = await call(ctx, "save_balances", { accounts: [{ ...CHECKING, balanceCents: 100_000, asOf: "2026-12-10T15:30:00Z" }, { ...CARD, asOf: new Date(NOW).toISOString() }] }, { now: LATER });
    assert.deepEqual(payload(again), { added: 0, updated: 1, unchanged: 1 });
    const accounts = (await ctx.store.financeBundle()).manualAccounts;
    assert.equal(accounts.filter((account) => account.id === "acct-plaid-plaidAcctChk001").length, 1, "no second account");
    assert.equal((await ctx.store.financeAccount("acct-plaid-plaidAcctChk001", LATER)).body.balanceCents, 100_000);
    assert.deepEqual((await ctx.store.financeAccount("acct-cash", NOW)).body, cashBefore);

    const activity = await ctx.client.execute("SELECT bot_name, action, detail FROM bot_activity ORDER BY occurred_at");
    assert.deepEqual(activity.rows.map((item) => [item.bot_name, item.action]), [
      ["Ledger", "mcp:save_balances"],
      ["Ledger", "mcp:save_balances"],
    ]);
    assert.equal(activity.rows[0].detail, "finance:accounts added 2, updated 0, unchanged 0");
  } finally {
    ctx.client.close();
  }
});

test("a Ledger refresh never overwrites Joe's debt terms", async () => {
  const ctx = await setup();
  try {
    const loan = { id: "plaidAcctLoan01", name: "Sample loan", type: "loan", balance: 5000 };
    await call(ctx, "save_balances", { accounts: [loan] });
    const patched = await ctx.store.financePatchDebtTerms("acct-plaid-plaidAcctLoan01", { rateBps: 650 }, NOW);
    assert.equal(patched.status, 200);
    await call(ctx, "save_balances", { accounts: [{ ...loan, balance: 4900 }] }, { now: LATER });
    const shown = (await ctx.store.financeAccount("acct-plaid-plaidAcctLoan01", LATER)).body;
    assert.equal(shown.balanceCents, 490_000);
    assert.equal(shown.rateBps, 650);
  } finally {
    ctx.client.close();
  }
});

test("save_transactions adds, then a resave of the same Plaid id updates without a duplicate", async () => {
  const ctx = await setup();
  try {
    await call(ctx, "save_balances", { accounts: [CHECKING] });
    const before = (await rows(ctx.store)).length;
    const first = await call(ctx, "save_transactions", { transactions: [txn("plaidTxn0001"), txn("plaidTxn0002", { amount: 5 })] });
    assert.deepEqual(payload(first), { added: 2, updated: 0, unchanged: 0 });
    const saved = await row(ctx.store, "plaidTxn0001");
    assert.equal(saved.id, "fin-plaid-plaidTxn0001");
    assert.equal(saved.source, "ledger");
    assert.equal(saved.accountId, "acct-plaid-plaidAcctChk001");
    assert.equal(saved.amountCents, -1234);
    assert.equal(saved.type, "expense");
    assert.equal(saved.ledger.original.amountCents, -1234);

    const same = await call(ctx, "save_transactions", { transactions: [txn("plaidTxn0001")] }, { now: LATER });
    assert.deepEqual(payload(same), { added: 0, updated: 0, unchanged: 1 });
    const changed = await call(ctx, "save_transactions", { transactions: [txn("plaidTxn0001", { amount: 15, name: "Sample Market 2" })] }, { now: LATER });
    assert.deepEqual(payload(changed), { added: 0, updated: 1, unchanged: 0 });
    assert.equal((await rows(ctx.store)).length, before + 2, "no second row");
    const shown = (await ctx.store.financeTransaction("fin-plaid-plaidTxn0001")).body;
    assert.equal(shown.amountCents, -1500);
    assert.equal(shown.payee, "Sample Market 2");
    const activity = await ctx.client.execute("SELECT action, detail FROM bot_activity WHERE action = 'mcp:save_transactions' ORDER BY occurred_at");
    assert.equal(activity.rows.length, 3);
    assert.equal(activity.rows[0].detail, "finance:transactions added 2, updated 0, unchanged 0");
  } finally {
    ctx.client.close();
  }
});

test("Joe's correction survives a resave and Ledger's new value lands in ledger.latest", async () => {
  const ctx = await setup();
  try {
    await call(ctx, "save_balances", { accounts: [CHECKING] });
    await call(ctx, "save_transactions", { transactions: [txn("plaidTxnFix01", { amount: 40 })] });
    const fixed = await ctx.store.financePatchTransaction("fin-plaid-plaidTxnFix01", { amountCents: -3800, category: "groceries" }, NOW);
    assert.equal(fixed.status, 200);
    const resave = await call(ctx, "save_transactions", { transactions: [txn("plaidTxnFix01", { amount: 41.5 })] }, { now: LATER });
    assert.deepEqual(payload(resave), { added: 0, updated: 1, unchanged: 0 });
    const stored = await row(ctx.store, "plaidTxnFix01");
    assert.equal(stored.correction.amountCents, -3800);
    assert.equal(stored.ledger.latest.amountCents, -4150);
    assert.equal(stored.ledger.original.amountCents, -4000);
    const shown = (await ctx.store.financeTransaction("fin-plaid-plaidTxnFix01")).body;
    assert.equal(shown.amountCents, -3800);
    assert.equal(shown.category, "groceries");
  } finally {
    ctx.client.close();
  }
});

test("manual rows are never touched, even by a matching id", async () => {
  const ctx = await setup();
  try {
    await call(ctx, "save_balances", { accounts: [CHECKING] });
    const manual = await ctx.store.financeCreateTransaction({ payee: "Hand entry", date: "2026-12-08", type: "expense", amountCents: 900, sourceId: "plaid:plaidTxnHand1" }, NOW);
    assert.equal(manual.status, 201);
    const beforeAll = JSON.stringify((await rows(ctx.store)).filter((item) => item.source !== "ledger"));
    const result = await call(ctx, "save_transactions", { transactions: [txn("plaidTxnHand1", { amount: 99 }), txn("plaidTxnNew01")] });
    assert.deepEqual(payload(result), { added: 1, updated: 0, unchanged: 1 });
    const afterAll = (await rows(ctx.store)).filter((item) => item.source !== "ledger");
    assert.equal(JSON.stringify(afterAll), beforeAll);
  } finally {
    ctx.client.close();
  }
});

test("amounts become whole cents with the app's sign; money in is a refund or income", async () => {
  assert.equal(dollarsToCents(12.345), 1235);
  assert.equal(dollarsToCents(-12.345), -1235);
  assert.equal(dollarsToCents(0.1 + 0.2), 30);
  assert.equal(dollarsToCents(19.99), 1999);
  const ctx = await setup();
  try {
    await call(ctx, "save_balances", { accounts: [CHECKING] });
    await call(ctx, "save_transactions", {
      transactions: [
        txn("plaidTxnRnd01", { amount: 12.345 }),
        txn("plaidTxnRef01", { amount: -8.5, category: "Groceries" }),
        txn("plaidTxnInc01", { amount: -2000, name: "Sample payroll", category: "Payroll" }),
        txn("plaidTxnMer01", { amount: 3, merchant: "Sample Cafe" }),
      ],
    });
    const rounded = await row(ctx.store, "plaidTxnRnd01");
    assert.equal(rounded.amountCents, -1235);
    assert.equal(rounded.type, "expense");
    const refund = await row(ctx.store, "plaidTxnRef01");
    assert.equal(refund.type, "refund");
    assert.equal(refund.amountCents, 850);
    assert.equal(refund.category, "groceries");
    const income = await row(ctx.store, "plaidTxnInc01");
    assert.equal(income.type, "income");
    assert.equal(income.amountCents, 200_000);
    assert.equal(income.category, null);
    assert.equal((await row(ctx.store, "plaidTxnMer01")).payee, "Sample Cafe");
  } finally {
    ctx.client.close();
  }
});

test("bad fields are named by position and nothing is saved", async () => {
  const ctx = await setup();
  try {
    await call(ctx, "save_balances", { accounts: [CHECKING] });
    const before = (await rows(ctx.store)).length;
    const bad = await call(ctx, "save_transactions", {
      transactions: [
        txn("plaidTxnOk001"),
        txn("plaidTxnBad01", { date: "2026-02-30" }),
        txn("plaidTxnBad02", { date: "12/08/2026", amount: 0 }),
        txn("plaidTxnBad03", { amount: "12.00", extra: true }),
        { accountId: CHECKING.id, date: "2026-12-08", name: " ", amount: 1 },
      ],
    });
    assert.equal(bad.isError, true);
    assert.deepEqual(payload(bad).fields, [
      "transactions[1].date",
      "transactions[2].date",
      "transactions[2].amount",
      "transactions[3].extra",
      "transactions[3].amount",
      "transactions[4].id",
      "transactions[4].name",
    ]);
    const unknown = await call(ctx, "save_transactions", { transactions: [txn("plaidTxnOk001"), txn("plaidTxnAcc01", { accountId: "plaidAcctNone1" })] });
    assert.equal(unknown.isError, true);
    assert.match(unknown.content[0].text, /save_balances first/);
    assert.deepEqual(payload(unknown).fields, ["transactions[1].accountId"]);
    const badBalance = await call(ctx, "save_balances", { accounts: [{ ...CHECKING, mask: "123456" }, { id: "x y", name: "", type: "", asOf: "soon" }] });
    assert.deepEqual(payload(badBalance).fields, [
      "accounts[0].mask",
      "accounts[1].id",
      "accounts[1].name",
      "accounts[1].type",
      "accounts[1].balance",
      "accounts[1].asOf",
    ]);
    assert.equal((await rows(ctx.store)).length, before);
    const activity = await ctx.client.execute("SELECT COUNT(*) AS n FROM bot_activity WHERE action = 'mcp:save_transactions'");
    assert.equal(Number(activity.rows[0].n), 0);
  } finally {
    ctx.client.close();
  }
});

test(`a call with more than ${SAVE_TRANSACTIONS_CAP} transactions is refused`, async () => {
  const ctx = await setup();
  try {
    await call(ctx, "save_balances", { accounts: [CHECKING] });
    const before = (await rows(ctx.store)).length;
    const many = Array.from({ length: SAVE_TRANSACTIONS_CAP + 1 }, (_, index) => txn(`plaidTxnMany${String(index).padStart(3, "0")}`));
    const refused = await call(ctx, "save_transactions", { transactions: many });
    assert.equal(refused.isError, true);
    assert.match(refused.content[0].text, /at most 200/);
    assert.equal((await rows(ctx.store)).length, before);
    const full = await call(ctx, "save_transactions", { transactions: many.slice(0, SAVE_TRANSACTIONS_CAP) });
    assert.deepEqual(payload(full), { added: SAVE_TRANSACTIONS_CAP, updated: 0, unchanged: 0 });
  } finally {
    ctx.client.close();
  }
});

test("a posted transaction that replaces a pending one updates that row", async () => {
  const ctx = await setup();
  try {
    await call(ctx, "save_balances", { accounts: [CHECKING] });
    await call(ctx, "save_transactions", { transactions: [txn("plaidTxnPend1", { pending: true, amount: 20 })] });
    assert.equal((await row(ctx.store, "plaidTxnPend1")).pending, true);
    const before = (await rows(ctx.store)).length;
    const posted = await call(ctx, "save_transactions", { transactions: [txn("plaidTxnPost1", { replaces: "plaidTxnPend1", amount: 22.5 })] }, { now: LATER });
    assert.deepEqual(payload(posted), { added: 0, updated: 1, unchanged: 0 });
    assert.equal((await rows(ctx.store)).length, before);
    const moved = await row(ctx.store, "plaidTxnPost1");
    assert.equal(moved.id, "fin-plaid-plaidTxnPend1");
    assert.equal(moved.pending, undefined);
    assert.equal((await ctx.store.financeTransaction(moved.id)).body.amountCents, -2250);
    assert.equal(await row(ctx.store, "plaidTxnPend1"), undefined);
    const again = await call(ctx, "save_transactions", { transactions: [txn("plaidTxnPost1", { replaces: "plaidTxnPend1", amount: 22.5 })] }, { now: LATER });
    assert.deepEqual(payload(again), { added: 0, updated: 0, unchanged: 1 });
  } finally {
    ctx.client.close();
  }
});

test("finance tools answer plainly when no finance store is wired", async () => {
  const ctx = await setup();
  try {
    const headers = new Headers({ authorization: `Bearer ${ctx.ledger}` });
    const result = await handleMcp({
      rawBody: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "save_balances", arguments: { accounts: [CHECKING] } } }),
      headers,
      env: ctx.env,
      now: NOW,
      client: ctx.client,
    });
    assert.equal(result.body.result.isError, true);
  } finally {
    ctx.client.close();
  }
});

// The same upsert on the other two stores the app can run Finance on.
async function storeJourney(store) {
  const balances = [{ plaidId: "plaidAcctChk001", name: "Sample checking", type: "checking", institution: "", mask: "0042", balanceCents: 50_000, balanceAsOf: NOW }];
  assert.deepEqual((await store.financeLedgerBalances(balances, NOW)).body, { added: 1, updated: 0, unchanged: 0 });
  assert.deepEqual((await store.financeLedgerBalances([{ ...balances[0], balanceCents: 49_000 }], LATER)).body, { added: 0, updated: 1, unchanged: 0 });
  const item = { plaidId: "plaidTxnStore1", replaces: "", payee: "Sample Market", date: "2026-12-08", cents: 1234, moneyIn: false, category: null, accountId: "acct-plaid-plaidAcctChk001", pending: false };
  assert.deepEqual((await store.financeLedgerTransactions([item], NOW)).body, { added: 1, updated: 0, unchanged: 0 });
  await store.financePatchTransaction("fin-plaid-plaidTxnStore1", { amountCents: -1000 }, NOW);
  assert.deepEqual((await store.financeLedgerTransactions([{ ...item, cents: 1300 }], LATER)).body, { added: 0, updated: 1, unchanged: 0 });
  const all = (await store.financeBundle()).transactions.filter((row) => row.sourceId === "plaid:plaidTxnStore1");
  assert.equal(all.length, 1);
  assert.equal(all[0].ledger.latest.amountCents, -1300);
  assert.equal((await store.financeTransaction("fin-plaid-plaidTxnStore1")).body.amountCents, -1000);
  const missing = await store.financeLedgerTransactions([{ ...item, plaidId: "plaidTxnStore2", accountId: "acct-plaid-none" }], LATER);
  assert.equal(missing.status, 400);
}

test("memory store: Ledger upserts", async () => {
  await storeJourney(installMemoryFinance({}));
});

test("upstash store: Ledger upserts", async () => {
  const fake = await startFakeUpstash();
  try {
    await storeJourney(createUpstashStore({ url: fake.url, token: fake.token, env: {} }));
  } finally {
    fake.stop();
  }
});

test("libsql store: Ledger upserts", async () => {
  const ctx = await setup();
  try {
    await storeJourney(ctx.store);
  } finally {
    ctx.client.close();
  }
});

test("a card payment or transfer is saved as a transfer, never spending", async () => {
  const ctx = await setup();
  try {
    await call(ctx, "save_balances", { accounts: [CHECKING] });
    await call(ctx, "save_transactions", {
      transactions: [txn("plaidTxnXfer1", { amount: 300, transfer: true }), txn("plaidTxnXfer2", { amount: 150, category: "LOAN_PAYMENTS_CREDIT_CARD_PAYMENT" })],
    });
    for (const id of ["plaidTxnXfer1", "plaidTxnXfer2"]) {
      const saved = await row(ctx.store, id);
      assert.equal(saved.type, "transfer");
      assert.equal(saved.category, null);
    }
    assert.equal((await row(ctx.store, "plaidTxnXfer1")).amountCents, -30_000);
  } finally {
    ctx.client.close();
  }
});

test("a late resend of a replaced pending id adds nothing", async () => {
  const ctx = await setup();
  try {
    await call(ctx, "save_balances", { accounts: [CHECKING] });
    await call(ctx, "save_transactions", { transactions: [txn("plaidTxnPend2", { pending: true })] });
    await call(ctx, "save_transactions", { transactions: [txn("plaidTxnPost2", { replaces: "plaidTxnPend2" })] }, { now: LATER });
    const before = (await rows(ctx.store)).length;
    const late = await call(ctx, "save_transactions", { transactions: [txn("plaidTxnPend2", { pending: true })] }, { now: LATER });
    assert.deepEqual(payload(late), { added: 0, updated: 0, unchanged: 1 });
    assert.equal((await rows(ctx.store)).length, before);
  } finally {
    ctx.client.close();
  }
});

test("an older balance reading never rolls a newer one back", async () => {
  const ctx = await setup();
  try {
    await call(ctx, "save_balances", { accounts: [{ ...CHECKING, balance: 500, asOf: "2026-12-10T15:00:00Z" }] });
    const old = await call(ctx, "save_balances", { accounts: [{ ...CHECKING, balance: 400, asOf: "2026-12-09T15:00:00Z" }] }, { now: LATER });
    assert.deepEqual(payload(old), { added: 0, updated: 0, unchanged: 1 });
    const account = (await ctx.store.financeBundle()).manualAccounts.find((item) => item.id === `acct-plaid-${CHECKING.id}`);
    assert.equal(account.balanceCents, 50_000);
  } finally {
    ctx.client.close();
  }
});

test("a pending charge linked to a bill payment is replaced in place when it posts, never counted twice", () => {
  const accounts = [{ id: "acct-plaid-plaidAcctChk001", mask: "0042", source: "ledger" }];
  const bill = { id: "fin-bill-1", payee: "Sample Power", date: "2026-12-08", category: null, type: "expense", amountCents: -5000, source: "bill", accountMask: "0042", createdAt: NOW, updatedAt: NOW };
  const base = { replaces: "", payee: "Sample Power", date: "2026-12-08", cents: 5000, moneyIn: false, category: null, accountId: accounts[0].id, transfer: false };
  const pending = saveLedgerTransactions([bill], [{ ...base, plaidId: "plaidTxnBillP", pending: true }], accounts, [], NOW);
  assert.equal(pending.rows.length, 1);
  assert.equal(pending.rows[0].sourceId, "plaid:plaidTxnBillP");
  const posted = saveLedgerTransactions(pending.rows, [{ ...base, plaidId: "plaidTxnBillY", replaces: "plaidTxnBillP", pending: false }], accounts, [], LATER);
  assert.equal(posted.rows.length, 1);
  assert.equal(posted.rows[0].id, "fin-bill-1");
  assert.equal(posted.rows[0].sourceId, "plaid:plaidTxnBillY");
  assert.equal(posted.rows[0].amountCents, -5000);
  const again = saveLedgerTransactions(posted.rows, [{ ...base, plaidId: "plaidTxnBillY", replaces: "plaidTxnBillP", pending: false }], accounts, [], LATER);
  assert.deepEqual(again.counts, { added: 0, updated: 0, unchanged: 1 });
});

test("save_balances and save_transactions refuse hub ids, so a resend can't make a second copy of an account", async () => {
  const ctx = await setup();
  try {
    await call(ctx, "save_balances", { accounts: [CHECKING] });
    const before = (await ctx.store.financeBundle()).manualAccounts.length;
    const manual = await call(ctx, "save_balances", { accounts: [{ ...CHECKING, id: "acct-cash", balance: 50 }] });
    assert.equal(manual.isError, true);
    assert.match(manual.content[0].text, /not hub ids/);
    const prefixed = await call(ctx, "save_balances", { accounts: [CHECKING, { ...CHECKING, id: "acct-plaid-plaidAcctChk001" }] });
    assert.equal(prefixed.isError, true);
    assert.deepEqual(payload(prefixed).fields, ["accounts[1].id"]);
    assert.equal((await ctx.store.financeBundle()).manualAccounts.length, before, "nothing saved");
    const txnOnHubAccount = await call(ctx, "save_transactions", { transactions: [txn("plaidTxn900", { accountId: "acct-plaid-plaidAcctChk001" })] });
    assert.equal(txnOnHubAccount.isError, true);
    assert.deepEqual(payload(txnOnHubAccount).fields, ["transactions[0].accountId"]);
    const ok = await call(ctx, "save_balances", { accounts: [{ ...CHECKING, balance: 99 }] }, { now: LATER });
    assert.equal(ok.isError, undefined);
  } finally {
    ctx.client.close();
  }
});
