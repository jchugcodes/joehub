import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@libsql/client";
import { applyGroups, defaultGroups, parseGroups, resolveGroups } from "../lib/account-groups.mjs";
import { accountsView } from "../lib/accounts-view.mjs";
import { installMemoryFinance } from "../lib/finance.mjs";
import { balanceTotals } from "../lib/headline.mjs";
import { createRuntime } from "../lib/store.mjs";
import { createUpstashStore } from "../lib/store-upstash.mjs";
import { migrateLibsql } from "../scripts/libsql-migrate.mjs";
import { startFakeUpstash } from "./support/fakes.mjs";

const NOW = Date.parse("2026-11-11T11:42:00.000Z");
const SEEDED = { NODE_ENV: "production" };

function acct(id, type, balanceCents, extra = {}) {
  return { id, name: `Sample ${id}`, type, balanceCents, ...extra };
}

const LIST = [
  acct("acct-a", "checking", 100_000),
  acct("acct-b", "savings", 250_000),
  acct("acct-c", "credit card", 40_000),
  acct("acct-d", "student", 900_000),
  acct("acct-e", "student", 600_000),
  acct("acct-f", "loan", 300_000),
  acct("acct-g", "checking", 5_000, { closed: true }),
];

test("the default group is the student-type accounts, found by type and never by name", () => {
  const renamed = LIST.map((account) => (account.type === "student" ? { ...account, name: "Something else" } : account));
  const groups = defaultGroups(renamed);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].accountIds, ["acct-d", "acct-e"]);
  assert.equal(groups[0].hidden, false);
  const named = LIST.map((account) => ({ ...account, name: "Student loans", type: account.type === "student" ? "loan" : account.type }));
  assert.deepEqual(defaultGroups(named), []);
  assert.deepEqual(defaultGroups([acct("one", "student", 1)]), []);
});

test("a saved list wins over the default, and an empty saved list means no groups", () => {
  assert.equal(resolveGroups(undefined, LIST).length, 1);
  assert.equal(resolveGroups(null, LIST).length, 1);
  assert.deepEqual(resolveGroups([], LIST), []);
  const kept = resolveGroups([{ id: "grp-x", name: "Mine", accountIds: ["acct-a", "acct-b", "gone"], hidden: true }], LIST);
  assert.deepEqual(kept, [{ id: "grp-x", name: "Mine", accountIds: ["acct-a", "acct-b"], hidden: true }]);
});

test("parseGroups checks names, accounts, sides and overlap", () => {
  const ok = (groups) => parseGroups({ groups }, LIST, NOW);
  assert.equal(ok([{ name: "  Cash  pile ", accountIds: ["acct-a", "acct-b"] }]).groups[0].name, "Cash pile");
  assert.equal(ok([{ name: "", accountIds: ["acct-a", "acct-b"] }]).field, "name");
  assert.equal(ok([{ name: "X", accountIds: ["acct-a"] }]).detail, "Pick at least two accounts.");
  assert.equal(ok([{ name: "X", accountIds: ["acct-a", "nope"] }]).field, "accountIds");
  assert.equal(ok([{ name: "X", accountIds: ["acct-a", "acct-g"] }]).field, "accountIds");
  assert.equal(ok([{ name: "X", accountIds: ["acct-a", "acct-c"] }]).detail, "A group holds assets or debts, not both.");
  assert.equal(ok([{ name: "X", accountIds: ["acct-a", "acct-b"] }, { name: "Y", accountIds: ["acct-b", "acct-a"] }]).field, "accountIds");
  assert.equal(ok([{ name: "X", accountIds: ["acct-a", "acct-b"], hidden: "yes" }]).field, "hidden");
  assert.equal(ok([{ id: "BAD ID", name: "X", accountIds: ["acct-a", "acct-b"] }]).field, "id");
  assert.equal(parseGroups({}, LIST).ok, false);
  assert.deepEqual(ok([]).groups, []);
});

test("hiding a group drops its accounts from every total in the screen's own math", () => {
  const groups = [{ id: "grp-d", name: "Loans pair", accountIds: ["acct-d", "acct-e"], hidden: false }];
  const shown = balanceTotals(applyGroups(LIST, groups));
  const hiddenGroups = [{ ...groups[0], hidden: true }];
  const applied = applyGroups(LIST, hiddenGroups);
  const gone = balanceTotals(applied);
  assert.equal(gone.debtCents, shown.debtCents - 1_500_000);
  assert.equal(gone.netWorthCents, shown.netWorthCents + 1_500_000);
  assert.equal(gone.cashCents, shown.cashCents);
  const view = accountsView(applied, hiddenGroups);
  assert.equal(view.totals.debtCents, gone.debtCents);
  assert.equal(view.sides[1].totalCents, gone.debtCents);
  assert.equal(view.hidden.groups[0].totalCents, 1_500_000);
  assert.equal(view.hidden.totalCents, 1_500_000);
  assert.equal(view.sides[1].parents.length, 0);
  const back = accountsView(applyGroups(LIST, groups), groups);
  assert.deepEqual(back.totals, shown);
  assert.equal(back.sides[1].parents[0].totalCents, 1_500_000);
  assert.equal(back.sides[1].totalCents, shown.debtCents);
  assert.equal(back.hidden.groups.length, 0);
});

// The same journey on every store: derive the default, save, hide, check every total, show, delete.
async function journey(store, label) {
  const first = await store.financeAccounts(NOW);
  assert.equal(first.accountGroups.length, 1, `${label}: the student loans start grouped`);
  assert.equal(first.accountGroups[0].name, "Student loans");
  const studentIds = first.accountGroups[0].accountIds;
  assert.ok(studentIds.length >= 2);
  assert.ok(first.accounts.filter((account) => studentIds.includes(account.id)).every((account) => account.type === "student"));

  const figures = async () => {
    const accounts = await store.financeAccounts(NOW);
    const overview = await store.financeOverview(NOW, "", "YTD", NOW);
    const card = (key) => overview.body.metrics.cards.find((item) => item.key === key).valueCents;
    const debts = await store.financeDebts(NOW);
    const view = accountsView(accounts.accounts, accounts.accountGroups);
    return {
      snapshotNet: accounts.netWorthCents,
      snapshotLiabilities: accounts.liabilitiesCents,
      viewNet: view.totals.netWorthCents,
      viewDebt: view.totals.debtCents,
      viewCash: view.totals.cashCents,
      overviewNet: overview.body.netWorthCents,
      cardNet: card("netWorth"),
      cardCash: card("cash"),
      cardDebt: card("debt"),
      debtsTotal: debts.totalCents,
      excluded: overview.body.metrics.excludedGroups || 0,
    };
  };
  const before = await figures();
  assert.equal(before.excluded, 0);
  assert.equal(before.snapshotNet, before.viewNet);
  assert.equal(before.overviewNet, before.viewNet);
  assert.equal(before.cardNet, before.viewNet);
  assert.equal(before.cardDebt, before.viewDebt);
  assert.equal(before.snapshotLiabilities, before.viewDebt);
  assert.equal(before.debtsTotal, before.viewDebt);

  // The first save by Joe persists the group; hiding is part of it.
  const owed = first.accounts.filter((account) => studentIds.includes(account.id)).reduce((sum, account) => sum + account.balanceCents, 0);
  const hide = await store.financeSaveAccountGroups({ groups: [{ ...first.accountGroups[0], hidden: true }] }, NOW);
  assert.equal(hide.status, 200);
  const after = await figures();
  assert.equal(after.viewDebt, before.viewDebt - owed, `${label}: debt drops`);
  assert.equal(after.viewNet, before.viewNet + owed, `${label}: net worth rises by what was owed`);
  assert.equal(after.viewCash, before.viewCash);
  assert.equal(after.snapshotNet, after.viewNet);
  assert.equal(after.snapshotLiabilities, after.viewDebt);
  assert.equal(after.overviewNet, after.viewNet, `${label}: Overview net worth agrees`);
  assert.equal(after.cardNet, after.viewNet, `${label}: net worth card agrees`);
  assert.equal(after.cardDebt, after.viewDebt, `${label}: debt card agrees`);
  assert.equal(after.cardCash, after.viewCash, `${label}: cash card agrees`);
  assert.equal(after.debtsTotal, after.viewDebt, `${label}: Debts agrees`);
  assert.equal(after.excluded, 1, `${label}: Overview says a group is excluded`);
  const hiddenList = await store.financeAccounts(NOW);
  assert.ok(hiddenList.accounts.filter((account) => studentIds.includes(account.id)).every((account) => account.groupHidden === true && account.hiddenFromNetWorth === false));

  // Show restores every figure.
  const show = await store.financeSaveAccountGroups({ groups: [{ ...first.accountGroups[0], hidden: false }] }, NOW);
  assert.equal(show.status, 200);
  assert.deepEqual(await figures(), before, `${label}: Show restores every total`);

  // Delete only ungroups: no account goes, and the default does not come back.
  const cleared = await store.financeSaveAccountGroups({ groups: [] }, NOW);
  assert.equal(cleared.status, 200);
  const last = await store.financeAccounts(NOW);
  assert.deepEqual(last.accountGroups, []);
  assert.equal(last.accounts.length, first.accounts.length);
  assert.deepEqual(await figures(), before);

  const bad = await store.financeSaveAccountGroups({ groups: [{ name: "One", accountIds: [studentIds[0]] }] }, NOW);
  assert.equal(bad.status, 400);
}

test("memory store: derive, hide, show and delete keep every total consistent", async () => {
  await journey(installMemoryFinance({}), "memory");
});

test("upstash store: derive, hide, show and delete keep every total consistent", async () => {
  const fake = await startFakeUpstash();
  try {
    const store = createUpstashStore({ url: fake.url, token: fake.token, env: SEEDED });
    await journey(store, "upstash");
  } finally {
    fake.stop();
  }
});

test("sqlite store: derive, hide, show and delete keep every total consistent", async () => {
  const fake = await startFakeUpstash();
  const client = createClient({ url: ":memory:" });
  await migrateLibsql({ client, url: ":memory:", test: true });
  try {
    const env = { ...SEEDED, UPSTASH_REDIS_REST_URL: fake.url, UPSTASH_REDIS_REST_TOKEN: fake.token, JOEHUB_BACKEND_FINANCE: "sqlite", JOEHUB_LIBSQL_URL: "libsql://example.turso.io" };
    await journey(createRuntime(env, { financeClient: client }).store, "sqlite");
  } finally {
    client.close();
    fake.stop();
  }
});

test("sqlite store: groups are one blob, written only on save, and survive a fresh read", async () => {
  const fake = await startFakeUpstash();
  const client = createClient({ url: ":memory:" });
  await migrateLibsql({ client, url: ":memory:", test: true });
  try {
    const env = { ...SEEDED, UPSTASH_REDIS_REST_URL: fake.url, UPSTASH_REDIS_REST_TOKEN: fake.token, JOEHUB_BACKEND_FINANCE: "sqlite", JOEHUB_LIBSQL_URL: "libsql://example.turso.io" };
    const store = createRuntime(env, { financeClient: client }).store;
    const first = await store.financeAccounts(NOW);
    assert.equal(first.accountGroups.length, 1);
    const none = await client.execute("SELECT COUNT(*) AS n FROM finance_blobs WHERE key = 'accountGroups'");
    assert.equal(Number(none.rows[0].n), 0, "reading never writes the default");
    await store.financeSaveAccountGroups({ groups: [{ ...first.accountGroups[0], hidden: true }] }, NOW);
    const stored = await client.execute("SELECT body FROM finance_blobs WHERE key = 'accountGroups'");
    assert.equal(JSON.parse(String(stored.rows[0].body))[0].hidden, true);
    // Another write rewrites the bundle and must keep the groups.
    await store.financePatchAccount("acct-student-01", { name: "Sample renamed" }, NOW);
    const again = createRuntime(env, { financeClient: client }).store;
    assert.equal((await again.financeAccounts(NOW)).accountGroups[0].hidden, true);
  } finally {
    client.close();
    fake.stop();
  }
});

test("a group that shrank to one member still saves, hides, shows, and lets another group be made", async () => {
  const store = installMemoryFinance({});
  const made = [];
  for (const name of ["a", "b", "c", "d"]) made.push((await store.financeCreateAccount({ name: `Sample ${name}`, type: "checking", balanceCents: 1000 }, NOW, `k-${name}`)).body.id);
  const [a, b, c, d] = made;
  await store.financeSaveAccountGroups({ groups: [] }, NOW);
  const first = await store.financeSaveAccountGroups({ groups: [{ name: "Pair", accountIds: [a, b] }] }, NOW);
  assert.equal(first.status, 200);
  const pair = first.body.accountGroups[0];
  assert.equal((await store.financePatchAccount(b, { closed: true }, NOW)).status, 200);
  const shrunk = (await store.financeAccounts(NOW)).accountGroups[0];
  assert.deepEqual(shrunk.accountIds, [a]);
  assert.equal((await store.financeSaveAccountGroups({ groups: [{ ...shrunk, hidden: true }] }, NOW)).status, 200);
  assert.equal((await store.financeSaveAccountGroups({ groups: [{ ...shrunk, hidden: false }] }, NOW)).status, 200);
  const more = await store.financeSaveAccountGroups({ groups: [{ ...shrunk }, { name: "Other", accountIds: [c, d] }] }, NOW);
  assert.equal(more.status, 200);
  assert.equal(more.body.accountGroups.length, 2);
  // A changed or new group still needs two.
  assert.equal((await store.financeSaveAccountGroups({ groups: [{ ...shrunk, accountIds: [c] }] }, NOW)).status, 400);
  assert.equal(pair.id, shrunk.id);
});
