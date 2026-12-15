import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@libsql/client";
import { handleMcp, LIST_GROCERY_CAP, LIST_TRANSACTIONS_CAP, MCP_ROLE_TOOLS } from "../lib/mcp.mjs";
import { createRuntime } from "../lib/store.mjs";
import { mintRoleToken } from "../scripts/ingest-token.mjs";
import { migrateLibsql } from "../scripts/libsql-migrate.mjs";

// MC to ME: Scout, Archer, the read tools, and Cato's grocery and journal tools. Every name, id and amount is made up.

const NOW = Date.parse("2026-12-15T15:00:00.000Z"); // Tue Dec 15, 2026, 10:00 ET
const ALL_SQLITE = {
  JOEHUB_BACKEND_TASKS: "sqlite",
  JOEHUB_BACKEND_GROCERY: "sqlite",
  JOEHUB_BACKEND_FINANCE: "sqlite",
  JOEHUB_BACKEND_JOBS: "sqlite",
  JOEHUB_BACKEND_JOURNAL: "sqlite",
  JOEHUB_LIBSQL_URL: "libsql://example.turso.io",
};

const EXPECTED = {
  "task-writer": ["add_task", "update_task", "list_tasks", "list_grocery", "add_grocery_item", "check_grocery_item", "add_journal_entry", "list_records", "save_records"],
  "finance-writer": ["save_transactions", "save_balances", "get_balances", "list_transactions", "list_records", "save_records"],
  "role-finder": ["post_roles", "list_records", "save_records"],
  "investments-feed": ["save_investments", "get_balances"],
  records: ["list_records", "save_records"],
};

async function setup(env = ALL_SQLITE) {
  const client = createClient({ url: ":memory:" });
  await migrateLibsql({ client, url: ":memory:", test: true });
  const tokens = {
    "task-writer": await mintRoleToken(client, "task-writer", "Cato", new Date(NOW)),
    "finance-writer": await mintRoleToken(client, "finance-writer", "Ledger", new Date(NOW)),
    "role-finder": await mintRoleToken(client, "role-finder", "Scout", new Date(NOW)),
    "investments-feed": await mintRoleToken(client, "investments-feed", "Archer", new Date(NOW)),
    records: await mintRoleToken(client, "records", "Sella", new Date(NOW)),
  };
  const store = createRuntime(env, { sqliteClient: client }).store;
  return { client, tokens, store, env };
}

let nextId = 1;

async function rpc(ctx, role, method, params, { now = NOW, appStore = ctx.store } = {}) {
  const headers = new Headers({ "content-type": "application/json", authorization: `Bearer ${ctx.tokens[role]}` });
  return handleMcp({ rawBody: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }), headers, env: ctx.env, now, client: ctx.client, appStore });
}

async function call(ctx, role, name, args, options) {
  const result = await rpc(ctx, role, "tools/call", { name, arguments: args }, options);
  assert.equal(result.status, 200);
  return result.body.result;
}

function payload(result) {
  const text = result.content[0].text;
  return JSON.parse(text.slice(text.indexOf("\n") + 1));
}

async function activity(client) {
  return (await client.execute("SELECT bot_name, action, detail FROM bot_activity ORDER BY rowid")).rows.map((row) => [String(row.bot_name), String(row.action), String(row.detail)]);
}

function role(n, extra = {}) {
  return { company: `Example Co ${n}`, title: "Analyst (example)", link: `https://jobs.example.com/listing/${n}`, ...extra };
}

function investments(extra = {}) {
  return {
    asOf: "2026-12-15T09:00:00-05:00",
    positions: [{ accountId: "acct-x", name: "Index fund (example)", valueCents: 150_000, asOf: "2026-12-15T09:00:00-05:00" }],
    history: [{ date: "2026-11-30", valueCents: 140_000, contributedCents: 130_000 }],
    dividends: [],
    plan: null,
    ...extra,
  };
}

test("each role sees exactly its tools and calling another role's tool is not allowed", async () => {
  const ctx = await setup();
  try {
    // mail is Posty's lane on the shared connector only; no token is minted for it, so it is checked in mcp-shared.
    assert.deepEqual(MCP_ROLE_TOOLS, { ...EXPECTED, mail: ["list_records", "save_records"] });
    for (const [name, tools] of Object.entries(EXPECTED)) {
      const listed = await rpc(ctx, name, "tools/list", {});
      assert.deepEqual(listed.body.result.tools.map((tool) => tool.name), tools, name);
    }
    const refusals = [
      ["role-finder", "save_investments", investments()],
      ["role-finder", "list_grocery", {}],
      ["investments-feed", "post_roles", { roles: [role(1)] }],
      ["investments-feed", "list_transactions", {}],
      ["task-writer", "get_balances", {}],
      ["task-writer", "post_roles", { roles: [role(1)] }],
      ["finance-writer", "add_journal_entry", { text: "Nope" }],
      ["finance-writer", "add_grocery_item", { name: "Nope" }],
    ];
    for (const [caller, tool, args] of refusals) {
      const refused = await call(ctx, caller, tool, args);
      assert.equal(refused.isError, true, `${caller} ${tool}`);
      assert.equal(refused.content[0].text, "not allowed");
    }
    assert.deepEqual(await activity(ctx.client), []);
  } finally {
    ctx.client.close();
  }
});

test("Scout's post_roles adds new listings, skips repeats, and logs counts under Scout", async () => {
  const ctx = await setup();
  try {
    const first = await call(ctx, "role-finder", "post_roles", { roles: [role(1), role(2, { fit: "good", arrangement: "remote" })] });
    assert.equal(first.isError, undefined);
    assert.deepEqual(payload(first), { added: 2, duplicates: 0 });
    const again = await call(ctx, "role-finder", "post_roles", { roles: [role(2), role(3), role(3)] });
    assert.deepEqual(payload(again), { added: 1, duplicates: 2 });
    const jobs = await ctx.store.listJobs();
    const found = (Array.isArray(jobs) ? jobs : jobs.jobs).filter((job) => job.source);
    assert.equal(found.length, 3);
    assert.ok(found.every((job) => job.source.name === "Scout" && job.review === "new"));
    const bad = await call(ctx, "role-finder", "post_roles", { roles: [{ company: "Example Co", title: "Analyst" }] });
    assert.equal(bad.isError, true);
    assert.deepEqual(payload(bad).fields, ["roles[0].link"]);
    const extra = await call(ctx, "role-finder", "post_roles", { roles: [role(4, { salary: "lots" })] });
    assert.deepEqual(payload(extra).fields, ["roles[0].salary"]);
    assert.deepEqual(await activity(ctx.client), [
      ["Scout", "mcp:post_roles", "jobs:roles added 2, duplicates 0"],
      ["Scout", "mcp:post_roles", "jobs:roles added 1, duplicates 2"],
    ]);
  } finally {
    ctx.client.close();
  }
});

test("Archer's save_investments replaces the whole snapshot and rejects bad fields", async () => {
  const ctx = await setup();
  try {
    const first = await call(ctx, "investments-feed", "save_investments", investments());
    assert.equal(first.isError, undefined);
    assert.deepEqual(payload(first), { saved: true, asOf: "2026-12-15T09:00:00-05:00" });
    const second = await call(ctx, "investments-feed", "save_investments", investments({
      positions: [{ accountId: "acct-y", name: "Bond fund (example)", valueCents: 50_000, asOf: "2026-12-15T09:00:00-05:00" }],
      history: [],
    }));
    assert.equal(second.isError, undefined);
    const shown = await ctx.store.financeInvestments(NOW);
    assert.deepEqual(shown.positions.map((item) => item.name), ["Bond fund (example)"]);
    assert.equal(shown.history.length, 0);
    const bad = await call(ctx, "investments-feed", "save_investments", investments({
      positions: [{ accountId: "acct-y", name: "Bond fund (example)", valueCents: -5, asOf: "2026-12-15T09:00:00-05:00", ticker: "X" }],
    }));
    assert.equal(bad.isError, true);
    assert.deepEqual(payload(bad).fields.sort(), ["positions[0].ticker", "positions[0].valueCents"]);
    const still = await ctx.store.financeInvestments(NOW);
    assert.deepEqual(still.positions.map((item) => item.name), ["Bond fund (example)"]);
    const log = await activity(ctx.client);
    assert.equal(log.length, 2);
    assert.deepEqual(log[1], ["Archer", "mcp:save_investments", "finance:investments positions 1, history 0, dividends 0"]);
  } finally {
    ctx.client.close();
  }
});

test("Cato's add_grocery_item and list_grocery round-trip, with duplicate and sourceId rules", async () => {
  const ctx = await setup();
  try {
    const before = payload(await call(ctx, "task-writer", "list_grocery", {}));
    const added = await call(ctx, "task-writer", "add_grocery_item", { name: "Sample crackers", quantity: "2 boxes", section: "Pantry" });
    assert.equal(added.isError, undefined);
    const item = payload(added).item;
    assert.deepEqual({ ...item, id: "x" }, { id: "x", name: "Sample crackers", quantity: "2 boxes", section: "Pantry" });
    const listed = payload(await call(ctx, "task-writer", "list_grocery", {}));
    assert.equal(listed.count, before.count + 1);
    assert.deepEqual(listed.items.find((row) => row.id === item.id), item);
    assert.ok(listed.items.every((row) => Object.keys(row).every((key) => ["id", "name", "quantity", "section", "sourceId"].includes(key))));

    const dupe = await call(ctx, "task-writer", "add_grocery_item", { name: "  sample CRACKERS " });
    assert.equal(dupe.isError, true);
    assert.match(dupe.content[0].text, /already on the grocery list/);

    const sourced = payload(await call(ctx, "task-writer", "add_grocery_item", { name: "Sample tea", sourceId: "cato:tea" }));
    const resent = await call(ctx, "task-writer", "add_grocery_item", { name: "Sample tea", quantity: "1 box", sourceId: "cato:tea" });
    assert.equal(payload(resent).updated, true);
    assert.equal(payload(resent).item.id, sourced.item.id);
    assert.equal(payload(resent).item.quantity, "1 box");

    const bad = await call(ctx, "task-writer", "add_grocery_item", { name: "Sample", aisle: "4" });
    assert.deepEqual(payload(bad).fields, ["aisle"]);
    const empty = await call(ctx, "task-writer", "add_grocery_item", { name: "  " });
    assert.deepEqual(payload(empty).fields, ["name"]);

    const checked = await call(ctx, "task-writer", "check_grocery_item", { id: item.id });
    assert.equal(checked.isError, undefined);
    const after = payload(await call(ctx, "task-writer", "list_grocery", {}));
    assert.equal(after.items.some((row) => row.id === item.id), false);
    const again = await call(ctx, "task-writer", "add_grocery_item", { name: "Sample crackers" });
    assert.equal(again.isError, undefined, "a checked-off item can be added again");
    const missing = await call(ctx, "task-writer", "check_grocery_item", { id: "no-such-item" });
    assert.equal(missing.isError, true);

    await call(ctx, "task-writer", "check_grocery_item", { id: sourced.item.id });
    const back = await call(ctx, "task-writer", "add_grocery_item", { name: "Sample tea", sourceId: "cato:tea" });
    assert.equal(payload(back).item.id, sourced.item.id);
    assert.ok(payload(await call(ctx, "task-writer", "list_grocery", {})).items.some((row) => row.id === sourced.item.id), "re-adding a checked item by sourceId puts it back");

    const log = (await activity(ctx.client)).map((row) => row.slice(0, 2));
    assert.deepEqual(log, [
      ["Cato", "mcp:add_grocery_item"],
      ["Cato", "mcp:add_grocery_item"],
      ["Cato", "mcp:update_grocery_item"],
      ["Cato", "mcp:check_grocery_item"],
      ["Cato", "mcp:add_grocery_item"],
      ["Cato", "mcp:check_grocery_item"],
      ["Cato", "mcp:update_grocery_item"],
    ]);
    assert.ok((await activity(ctx.client)).every((row) => !row[2].includes("crackers") && !row[2].includes("tea")));
  } finally {
    ctx.client.close();
  }
});

test("list_grocery caps its answer and leaves checked items out", async () => {
  const ctx = await setup();
  const items = Array.from({ length: LIST_GROCERY_CAP + 20 }, (_, i) => ({ id: `item-${i}`, name: `Sample ${i}`, notes: "long notes stay out", checked: i % 50 === 0, createdAt: i }));
  const fake = { listGrocery: async () => items };
  try {
    const listed = payload(await call(ctx, "task-writer", "list_grocery", {}, { appStore: fake }));
    assert.equal(listed.count, LIST_GROCERY_CAP + 20 - 5);
    assert.equal(listed.items.length, LIST_GROCERY_CAP);
    assert.deepEqual(listed.items[0], { id: "item-1", name: "Sample 1" });
  } finally {
    ctx.client.close();
  }
});

async function ledgerData(ctx) {
  await call(ctx, "finance-writer", "save_balances", {
    accounts: [
      { id: "plaidAcctChk001", name: "Sample checking", type: "depository", balance: 1234.56, asOf: "2026-12-15T08:00:00Z" },
      { id: "plaidAcctCard01", name: "Sample card", type: "credit", balance: 210.4 },
    ],
  });
  const txn = (id, date, amount, extra = {}) => ({ id, accountId: "plaidAcctChk001", date, name: "Sample Market", amount, ...extra });
  await call(ctx, "finance-writer", "save_transactions", {
    transactions: [
      txn("plaidTxnToday1", "2026-12-15", 12.34, { pending: true }),
      txn("plaidTxnFix001", "2026-12-10", 40),
      txn("plaidTxnEdge01", "2026-11-16", 5),
      txn("plaidTxnOld001", "2026-11-15", 6),
      txn("plaidTxnOld002", "2026-09-01", 7),
    ],
  });
  const fixed = await ctx.store.financePatchTransaction("fin-plaid-plaidTxnFix001", { amountCents: -3800, payee: "Sample Grocer" }, NOW);
  assert.equal(fixed.status, 200);
}

test("get_balances answers Ledger and Archer with compact open accounts", async () => {
  const ctx = await setup();
  try {
    await ledgerData(ctx);
    const closed = await ctx.store.financeCreateAccount({ name: "Old sample savings", type: "savings", balanceCents: 100 }, NOW);
    assert.equal(closed.status, 201);
    await ctx.store.financePatchAccount(closed.body.id, { closed: true }, NOW);
    for (const caller of ["finance-writer", "investments-feed"]) {
      const result = payload(await call(ctx, caller, "get_balances", {}));
      const checking = result.accounts.find((account) => account.id === "acct-plaid-plaidAcctChk001");
      assert.deepEqual(checking, {
        id: "acct-plaid-plaidAcctChk001",
        name: "Sample checking",
        type: "checking",
        balanceCents: 123456,
        balanceAsOf: "2026-12-15T08:00:00.000Z",
        source: "ledger",
      });
      assert.equal(result.accounts.some((account) => account.name === "Old sample savings"), false);
      assert.equal(result.count, result.accounts.length);
    }
    const bad = await call(ctx, "investments-feed", "get_balances", { all: true });
    assert.deepEqual(payload(bad).fields, ["all"]);
  } finally {
    ctx.client.close();
  }
});

test("list_transactions shows corrected values inside the day window, newest first", async () => {
  const ctx = await setup();
  try {
    await ledgerData(ctx);
    const month = payload(await call(ctx, "finance-writer", "list_transactions", {}));
    assert.equal(month.from, "2026-11-16");
    assert.equal(month.to, "2026-12-15");
    const ids = month.transactions.map((row) => row.id).filter((id) => id.startsWith("fin-plaid-"));
    assert.deepEqual(ids, ["fin-plaid-plaidTxnToday1", "fin-plaid-plaidTxnFix001", "fin-plaid-plaidTxnEdge01"]);
    const fix = month.transactions.find((row) => row.id === "fin-plaid-plaidTxnFix001");
    assert.deepEqual(fix, {
      id: "fin-plaid-plaidTxnFix001",
      date: "2026-12-10",
      payee: "Sample Grocer",
      amountCents: -3800,
      type: "expense",
      category: fix.category,
      accountId: "acct-plaid-plaidAcctChk001",
      pending: false,
      corrected: true,
      excluded: false,
    });
    const today = month.transactions.find((row) => row.id === "fin-plaid-plaidTxnToday1");
    assert.equal(today.pending, true);
    assert.equal(today.corrected, false);

    const week = payload(await call(ctx, "finance-writer", "list_transactions", { days: 7 }));
    assert.equal(week.from, "2026-12-09");
    assert.deepEqual(week.transactions.map((row) => row.id).filter((id) => id.startsWith("fin-plaid-")), ["fin-plaid-plaidTxnToday1", "fin-plaid-plaidTxnFix001"]);
    const wide = payload(await call(ctx, "finance-writer", "list_transactions", { days: 90 }));
    assert.equal(wide.from, "2026-09-17");
    assert.equal(wide.transactions.some((row) => row.id === "fin-plaid-plaidTxnOld001"), true);
    assert.equal(wide.transactions.some((row) => row.id === "fin-plaid-plaidTxnOld002"), false);
    for (const days of [0, 91, 1.5, "30"]) {
      const bad = await call(ctx, "finance-writer", "list_transactions", { days });
      assert.equal(bad.isError, true, String(days));
      assert.deepEqual(payload(bad).fields, ["days"]);
    }
  } finally {
    ctx.client.close();
  }
});

test("list_transactions caps its answer at the newest rows", async () => {
  const ctx = await setup();
  const rows = Array.from({ length: LIST_TRANSACTIONS_CAP + 50 }, (_, i) => ({
    id: `fin-${i}`,
    date: `2026-12-${String(1 + (i % 15)).padStart(2, "0")}`,
    payee: "Sample shop",
    amountCents: -100,
    type: "expense",
    category: null,
    createdAt: i,
  }));
  const fake = { financeBundle: async () => ({ transactions: rows }), financeLedgerTransactions: async () => null };
  try {
    const listed = payload(await call(ctx, "finance-writer", "list_transactions", {}, { appStore: fake }));
    assert.equal(listed.count, LIST_TRANSACTIONS_CAP + 50);
    assert.equal(listed.transactions.length, LIST_TRANSACTIONS_CAP);
    assert.equal(listed.transactions[0].date, "2026-12-15");
    assert.match(listed.transactions.at(-1).date, /^2026-12-/);
  } finally {
    ctx.client.close();
  }
});

test("Cato's add_journal_entry saves a check-in under his name, and is refused while Journal is off the hub database", async () => {
  const ctx = await setup();
  try {
    const saved = await call(ctx, "task-writer", "add_journal_entry", { text: "Sample check-in: a quiet day." });
    assert.equal(saved.isError, undefined);
    assert.equal(payload(saved).day, "2026-12-15");
    const entries = (await ctx.store.listJournalEntries()).entries;
    assert.equal(entries.length, 1);
    assert.equal(entries[0].text, "Sample check-in: a quiet day.");
    assert.equal(entries[0].author, "Cato");
    const empty = await call(ctx, "task-writer", "add_journal_entry", { text: "   " });
    assert.equal(empty.isError, true);
    const log = await activity(ctx.client);
    assert.equal(log.length, 1);
    assert.deepEqual(log[0].slice(0, 2), ["Cato", "mcp:add_journal_entry"]);
    assert.equal(log[0][2].includes("quiet"), false);
  } finally {
    ctx.client.close();
  }

  const { JOEHUB_BACKEND_JOURNAL, ...journalOff } = ALL_SQLITE;
  assert.equal(JOEHUB_BACKEND_JOURNAL, "sqlite");
  const off = await setup(journalOff);
  try {
    const refused = await call(off, "task-writer", "add_journal_entry", { text: "Sample check-in." });
    assert.equal(refused.isError, true);
    assert.equal(refused.content[0].text, "journal not on the hub database yet");
    const rows = await off.client.execute("SELECT COUNT(*) AS n FROM journal_docs");
    assert.equal(Number(rows.rows[0].n), 0);
  } finally {
    off.client.close();
  }
});
