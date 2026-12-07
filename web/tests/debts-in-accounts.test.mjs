import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@libsql/client";
import { accountsView } from "../lib/accounts-view.mjs";
import { forecastCashflow } from "../lib/forecast.mjs";
import { accountGroup, createAccount, installMemoryFinance, parseAccount, rollUpAccounts } from "../lib/finance.mjs";
import { balanceTotals } from "../lib/headline.mjs";
import { createRuntime } from "../lib/store.mjs";
import { createUpstashStore } from "../lib/store-upstash.mjs";
import { migrateLibsql } from "../scripts/libsql-migrate.mjs";
import { startFakeUpstash } from "./support/fakes.mjs";

// SA: Debts live in Accounts as Loans, Cards and Owed. Fictional figures only.
const NOW = Date.parse("2026-11-20T12:00:00-05:00");
const SEEDED = { NODE_ENV: "production" };

function acct(id, type, balanceCents, extra = {}) {
  return { id, name: `Sample ${id}`, type, balanceCents, group: accountGroup(type), ...extra };
}

const LIST = [
  acct("acct-chk", "checking", 500_000),
  acct("acct-card", "credit card", 40_000),
  acct("acct-auto", "loan", 700_000),
  acct("acct-stu", "student", 300_000),
  acct("acct-owed", "owed", 25_000, { nextDue: "2026-11-25" }),
];

test("the debt side splits into Loans, Cards and Owed, in that order", () => {
  const debt = accountsView(LIST).sides[1];
  assert.deepEqual(debt.groups.map((group) => group.name), ["Loans", "Cards", "Owed"]);
  assert.deepEqual(debt.groups[0].accounts.map((account) => account.id), ["acct-auto", "acct-stu"]);
  assert.deepEqual(debt.groups[1].accounts.map((account) => account.id), ["acct-card"]);
  assert.deepEqual(debt.groups[2].accounts.map((account) => account.id), ["acct-owed"]);
  assert.equal(accountGroup("owed"), "Owed");
  assert.equal(debt.groups.reduce((sum, group) => sum + group.totalCents, 0), debt.totalCents);
});

test("owed counts in the debt total and in net worth, and a hidden or closed one does not", () => {
  const without = LIST.filter((account) => account.type !== "owed");
  assert.equal(balanceTotals(LIST).debtCents, balanceTotals(without).debtCents + 25_000);
  assert.equal(balanceTotals(LIST).netWorthCents, balanceTotals(without).netWorthCents - 25_000);
  assert.equal(rollUpAccounts(LIST).liabilitiesCents, balanceTotals(LIST).debtCents);
  assert.equal(accountsView(LIST).totals.debtCents, balanceTotals(LIST).debtCents);
  const hidden = LIST.map((account) => (account.type === "owed" ? { ...account, hiddenFromNetWorth: true } : account));
  assert.equal(balanceTotals(hidden).debtCents, balanceTotals(without).debtCents);
  const closed = LIST.map((account) => (account.type === "owed" ? { ...account, closed: true } : account));
  assert.equal(balanceTotals(closed).debtCents, balanceTotals(without).debtCents);
});

test("a user group keeps its owed members on the debt side", () => {
  const groups = [{ id: "grp-mix", name: "Little debts", accountIds: ["acct-card", "acct-owed"], hidden: false }];
  const debt = accountsView(LIST, groups).sides[1];
  assert.equal(debt.parents.length, 1);
  assert.equal(debt.parents[0].totalCents, 65_000);
  assert.deepEqual(debt.groups.map((group) => group.name), ["Loans"]);
});

test("the forecast takes an owed item out of cash on its due date", () => {
  const result = forecastCashflow(LIST, [], NOW);
  assert.deepEqual(result.events.map((event) => [event.date, event.kind, event.owedId, event.amountCents, event.balanceCents]), [["2026-11-25", "owed", "acct-owed", -25_000, 475_000]]);
  assert.equal(result.endCents, 475_000);
  assert.deepEqual(result.unknowns, []);
});

test("an owed item with no due date is listed as not counted, and one outside the window is left out", () => {
  const none = LIST.map((account) => (account.type === "owed" ? { ...account, nextDue: undefined } : account));
  const listed = forecastCashflow(none, [], NOW);
  assert.equal(listed.events.length, 0);
  assert.equal(listed.endCents, 500_000);
  assert.deepEqual(listed.unknowns.map((item) => [item.owedId, item.kind, item.detail]), [["acct-owed", "due", "No due date, so it is not counted"]]);
  const later = LIST.map((account) => (account.type === "owed" ? { ...account, nextDue: "2027-02-01" } : account));
  const far = forecastCashflow(later, [], NOW);
  assert.equal(far.events.length, 0);
  assert.equal(far.unknowns.length, 0);
  const past = forecastCashflow(LIST.map((account) => (account.type === "owed" ? { ...account, nextDue: "2026-11-01" } : account)), [], NOW);
  assert.equal(past.events.length, 0);
  assert.deepEqual(past.unknowns.map((item) => [item.owedId, item.kind, item.detail]), [["acct-owed", "due", "Past due, so it is not counted"]]);
  const sameDay = forecastCashflow(LIST.map((account) => (account.type === "owed" ? { ...account, nextDue: "2026-11-20" } : account)), [], NOW);
  assert.equal(sameDay.events[0].date, "2026-11-20");
  const outOfCash = LIST.map((account) => (account.type === "owed" ? { ...account, group: "Hidden" } : account));
  assert.equal(forecastCashflow(outOfCash, [], NOW).events.length, 0);
});

test("owed validation: a name, an amount above zero, a real due date, and no due date on other types", () => {
  const ok = parseAccount({ name: "  Sam   (example) ", type: "owed", balanceCents: 12_000, dueDate: "2026-12-01" });
  assert.equal(ok.ok, true);
  assert.equal(ok.draft.name, "Sam (example)");
  assert.equal(ok.draft.nextDue, "2026-12-01");
  assert.equal(parseAccount({ name: "Sam", type: "owed", balanceCents: 12_000 }).draft.nextDue, "");
  assert.deepEqual(parseAccount({ name: "", type: "owed", balanceCents: 100 }), { ok: false, detail: "Enter a name.", field: "name" });
  assert.equal(parseAccount({ name: "Sam", type: "owed", balanceCents: 0 }).field, "balance");
  assert.equal(parseAccount({ name: "Sam", type: "owed", balanceCents: -5 }).field, "balance");
  assert.equal(parseAccount({ name: "Sam", type: "owed", balanceCents: 1.5 }).field, "balance");
  assert.equal(parseAccount({ name: "Sam", type: "owed", balanceCents: 100, dueDate: "2026-02-30" }).field, "dueDate");
  assert.equal(parseAccount({ name: "Sam", type: "owed", balanceCents: 100, dueDate: "soon" }).field, "dueDate");
  assert.equal(parseAccount({ name: "Sam", type: "checking", balanceCents: 100, dueDate: "2026-12-01" }).field, "dueDate");
  assert.equal(parseAccount({ name: "Sam", type: "checking", balanceCents: 100, dueDate: "" }).ok, true);
  const created = createAccount([], { name: "Sam", type: "owed", balanceCents: 100 }, NOW);
  assert.equal(created.status, 201);
  assert.equal("nextDue" in created.account, false, "no due date is stored as no field");
  assert.equal(created.body.group, "Owed");
});

// The same journey on every store: add, read back, totals, forecast, edit, clear the date, reject bad input, delete.
async function journey(store, label) {
  const before = await store.financeAccounts(NOW);
  const debtBefore = accountsView(before.accounts, before.accountGroups).totals.debtCents;
  const created = await store.financeCreateAccount({ name: "Rent share (example)", type: "owed", balanceCents: 31_000, dueDate: "2026-11-27" }, NOW, `owed-${label}`);
  assert.equal(created.status, 201, label);
  assert.equal(created.body.group, "Owed");
  assert.equal(created.body.nextDue, "2026-11-27");
  const id = created.body.id;

  const listed = await store.financeAccounts(NOW);
  const row = listed.accounts.find((account) => account.id === id);
  assert.equal(row.type, "owed", `${label}: stored as owed`);
  assert.equal(row.nextDue, "2026-11-27");
  assert.equal(listed.liabilitiesCents, before.liabilitiesCents + 31_000, `${label}: the debt total grows`);
  assert.equal(accountsView(listed.accounts, listed.accountGroups).totals.debtCents, debtBefore + 31_000);
  assert.equal(listed.netWorthCents, before.netWorthCents - 31_000, `${label}: net worth drops`);
  const overview = await store.financeOverview(NOW, "", "YTD", NOW);
  assert.equal(overview.body.metrics.cards.find((card) => card.key === "debt").valueCents, debtBefore + 31_000, `${label}: the Debt card agrees`);

  const withDate = forecastCashflow(listed.accounts, [], NOW);
  const event = withDate.events.find((item) => item.owedId === id);
  assert.equal(event.date, "2026-11-27");
  assert.equal(event.amountCents, -31_000);

  const edited = await store.financePatchAccount(id, { name: "Rent share (example)", type: "owed", balanceCents: 20_000, dueDate: "" }, NOW);
  assert.equal(edited.status, 200, label);
  assert.equal("nextDue" in edited.body, false);
  const again = await store.financeAccounts(NOW);
  assert.equal(again.liabilitiesCents, before.liabilitiesCents + 20_000);
  const noDate = forecastCashflow(again.accounts, [], NOW);
  assert.equal(noDate.events.some((item) => item.owedId === id), false);
  assert.deepEqual(noDate.unknowns.filter((item) => item.owedId === id).map((item) => item.kind), ["due"]);

  assert.equal((await store.financePatchAccount(id, { balanceCents: 0 }, NOW)).status, 400);
  assert.equal((await store.financePatchAccount(id, { dueDate: "2026-13-40" }, NOW)).status, 400);
  assert.equal((await store.financeCreateAccount({ name: "", type: "owed", balanceCents: 100 }, NOW, `bad-${label}`)).status, 400);
  assert.equal((await store.financeAccounts(NOW)).liabilitiesCents, before.liabilitiesCents + 20_000, `${label}: bad input changes nothing`);

  assert.equal((await store.financeDeleteAccount(id)).status, 200, label);
  const last = await store.financeAccounts(NOW);
  assert.equal(last.accounts.some((account) => account.id === id), false);
  assert.equal(last.liabilitiesCents, before.liabilitiesCents, `${label}: the debt total returns`);
  assert.equal((await store.financeDeleteAccount(id)).status, 404);
}

test("memory store: owed create, edit and delete round trip", async () => {
  await journey(installMemoryFinance({}), "memory");
});

test("upstash store: owed create, edit and delete round trip", async () => {
  const fake = await startFakeUpstash();
  try {
    await journey(createUpstashStore({ url: fake.url, token: fake.token, env: SEEDED }), "upstash");
  } finally {
    fake.stop();
  }
});

test("libsql store: owed create, edit and delete round trip", async () => {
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
