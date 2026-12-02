import assert from "node:assert/strict";
import test from "node:test";
import { accountsView, isDebtType, staleSummary } from "../lib/accounts-view.mjs";
import { rollUpAccounts, SEED_ACCOUNTS } from "../lib/finance.mjs";
import { balanceTotals } from "../lib/headline.mjs";

// Fictional figures only.
const ACCOUNTS = [
  { id: "a1", type: "checking", balanceCents: 120_050 },
  { id: "a2", type: "savings", balanceCents: 300_001 },
  { id: "a3", type: "cash", balanceCents: 4_99 },
  { id: "a4", type: "brokerage", balanceCents: 1_000_000 },
  { id: "a5", type: "retirement", balanceCents: 250_000 },
  { id: "a6", type: "other", balanceCents: 12_34 },
  { id: "a7", type: "credit card", balanceCents: 45_67 },
  { id: "a8", type: "student", balanceCents: 2_500_000 },
  { id: "a9", type: "loan", balanceCents: 99 },
  { id: "a10", type: "installment", balanceCents: 480_00 },
  { id: "h1", type: "savings", balanceCents: 777_00, hiddenFromNetWorth: true },
  { id: "h2", type: "credit card", balanceCents: 55_00, hiddenFromNetWorth: true },
  { id: "c1", type: "credit card", balanceCents: 9_999_00, closed: true },
  { id: "c2", type: "checking", balanceCents: 1_234_00, closed: true, hiddenFromNetWorth: true },
];

const total = (rows) => rows.reduce((sum, item) => sum + item.totalCents, 0);
const group = (view, name) => view.sides.flatMap((side) => side.groups).find((item) => item.name === name);

test("the Accounts headline is headline.mjs's net worth, and assets − debt reconciles to it", () => {
  const view = accountsView(ACCOUNTS);
  const totals = balanceTotals(ACCOUNTS);
  assert.deepEqual(view.totals, totals);
  const [assets, debt] = view.sides;
  assert.equal(assets.key, "assets");
  assert.equal(debt.key, "debt");
  assert.equal(assets.totalCents, totals.assetsCents);
  assert.equal(debt.totalCents, totals.debtCents);
  assert.equal(assets.totalCents - debt.totalCents, totals.netWorthCents);
  // The server's roll-up agrees too.
  const rolled = rollUpAccounts(ACCOUNTS);
  assert.equal(rolled.netWorthCents, view.totals.netWorthCents);
  assert.equal(rolled.liabilitiesCents, debt.totalCents);
});

test("group subtotals add up to their side, and each group to its accounts", () => {
  const view = accountsView(ACCOUNTS);
  for (const side of view.sides) {
    assert.equal(total(side.groups), side.totalCents, side.label);
    for (const item of side.groups) assert.equal(item.accounts.reduce((sum, account) => sum + account.balanceCents, 0), item.totalCents, item.name);
  }
  assert.deepEqual(view.sides[0].groups.map((item) => item.name), ["Checking", "Savings", "Brokerage", "Other"]);
  assert.deepEqual(view.sides[1].groups.map((item) => item.name), ["Credit cards", "Loans"]);
  // Cash on Overview is the Checking and Savings groups here.
  assert.equal(group(view, "Checking").totalCents + group(view, "Savings").totalCents, view.totals.cashCents);
  assert.equal(group(view, "Brokerage").totalCents, 1_000_000 + 250_000);
  assert.equal(group(view, "Loans").totalCents, 2_500_000 + 99 + 480_00);
});

test("hidden and closed accounts stay out of every total; hidden ones are listed apart", () => {
  const view = accountsView(ACCOUNTS);
  const listed = view.sides.flatMap((side) => side.groups.flatMap((item) => item.accounts.map((account) => account.id)));
  for (const id of ["h1", "h2", "c1", "c2"]) assert.equal(listed.includes(id), false, id);
  assert.deepEqual(view.hidden.accounts.map((account) => account.id), ["h1", "h2"]);
  assert.equal(view.hidden.totalCents, 777_00 + 55_00);
  const open = ACCOUNTS.filter((account) => !account.hiddenFromNetWorth && !account.closed);
  assert.deepEqual(accountsView(open).totals, view.totals);
});

test("debt is exactly what headline.mjs counts as debt", () => {
  for (const type of ["credit card", "loan", "installment", "student"]) assert.equal(isDebtType(type), true, type);
  for (const type of ["checking", "savings", "cash", "brokerage", "investment", "retirement", "crypto", "other", "mystery"]) assert.equal(isDebtType(type), false, type);
});

test("the seeded accounts reconcile the same way", () => {
  const view = accountsView(SEED_ACCOUNTS);
  assert.equal(view.totals.netWorthCents, rollUpAccounts(SEED_ACCOUNTS).netWorthCents);
  assert.equal(view.sides[0].totalCents - view.sides[1].totalCents, view.totals.netWorthCents);
  for (const side of view.sides) assert.equal(total(side.groups), side.totalCents);
});

test("no accounts is all zeros with no groups", () => {
  const view = accountsView([]);
  assert.deepEqual(view.totals, { assetsCents: 0, cashCents: 0, debtCents: 0, netWorthCents: 0 });
  assert.deepEqual(view.sides.map((side) => side.groups.length), [0, 0]);
  assert.equal(view.hidden.accounts.length, 0);
});

test("the stale summary counts stale listed balances and names the oldest as-of date", () => {
  const rows = [
    { id: "s1", type: "checking", balanceCents: 1, stale: true, balanceAsOf: "2026-11-11T13:00:00.000Z" },
    { id: "s2", type: "savings", balanceCents: 1, stale: true, balanceAsOf: "2026-11-08T14:14:00.000Z" },
    { id: "s3", type: "loan", balanceCents: 1, stale: true, hiddenFromNetWorth: true, balanceAsOf: "2026-11-09T12:00:00.000Z" },
    { id: "s4", type: "credit card", balanceCents: 1, stale: true, closed: true, balanceAsOf: "2026-10-01T12:00:00.000Z" },
    { id: "f1", type: "checking", balanceCents: 1, stale: false, balanceAsOf: "2026-10-02T12:00:00.000Z" },
  ];
  assert.deepEqual(staleSummary(rows), { count: 3, since: "2026-11-08T14:14:00.000Z" });
  assert.deepEqual(staleSummary([]), { count: 0, since: null });
  assert.deepEqual(staleSummary([{ id: "x", stale: true, balanceAsOf: null }]), { count: 1, since: null });
});
