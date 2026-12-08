import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@libsql/client";
import { nextAutopay } from "../lib/bills-view.mjs";
import { installMemoryFinance } from "../lib/finance.mjs";
import { forecastCashflow } from "../lib/forecast.mjs";
import { createIncome, deleteIncome, patchIncome } from "../lib/income.mjs";
import { createRuntime } from "../lib/store.mjs";
import { createUpstashStore } from "../lib/store-upstash.mjs";
import { migrateLibsql } from "../scripts/libsql-migrate.mjs";
import { startFakeUpstash } from "./support/fakes.mjs";

// FG-2. Fictional accounts and income only. "Now" is Fri Nov 20, 2026, 12:00 ET, so the window ends Dec 20.
const NOW = Date.parse("2026-11-20T12:00:00-05:00");

function account(id, balanceCents, extra = {}) {
  return { id, name: `${id} (example)`, type: "checking", group: "Banking", balanceCents, balanceAsOf: "2026-11-20T15:00:00.000Z", stale: false, closed: false, hiddenFromNetWorth: false, ...extra };
}

function income(id, nextDate, amountCents, extra = {}) {
  return { id: `inc-${id}`, name: `Paycheck ${id} (example)`, amountCents, nextDate, recurrence: "monthly", accountId: "acct-a", ...extra };
}

const dates = (result, id) => result.events.filter((event) => event.incomeId === id).map((event) => event.date);

test("nextAutopay steps biweekly every 14 days from the stored date, and weekly is unchanged", () => {
  const pay = { dueDate: "2026-11-06", recurrence: "biweekly" };
  assert.equal(nextAutopay(pay, "2026-11-06"), "2026-11-06");
  assert.equal(nextAutopay(pay, "2026-11-07"), "2026-11-20");
  assert.equal(nextAutopay(pay, "2026-11-20"), "2026-11-20");
  assert.equal(nextAutopay(pay, "2026-11-21"), "2026-12-04");
  assert.equal(nextAutopay({ dueDate: "2027-02-01", recurrence: "biweekly" }, "2026-11-20"), "2027-02-01");
  assert.equal(nextAutopay({ dueDate: "2026-11-06", recurrence: "weekly" }, "2026-11-21"), "2026-11-27");
});

test("income lands on its dates: biweekly, weekly, and a date saved on the 31st", () => {
  const result = forecastCashflow(
    [account("acct-a", 10_000)],
    [],
    NOW,
    30,
    [
      income("bi", "2026-11-06", 100_000, { recurrence: "biweekly" }),
      income("week", "2026-11-13", 5_000, { recurrence: "weekly" }),
      income("end", "2026-08-31", 20_000),
    ],
  );
  assert.deepEqual(dates(result, "inc-bi"), ["2026-11-20", "2026-12-04", "2026-12-18"]);
  assert.deepEqual(dates(result, "inc-week"), ["2026-11-20", "2026-11-27", "2026-12-04", "2026-12-11", "2026-12-18"]);
  assert.deepEqual(dates(result, "inc-end"), ["2026-11-30"], "Aug 31 monthly lands on the last day of November");
  assert.ok(result.events.every((event) => event.kind === "income" && event.amountCents > 0));
  assert.equal(result.endCents, 10_000 + 3 * 100_000 + 5 * 5_000 + 20_000);
});

test("month-end income clamps to a short month and returns to the 31st", () => {
  // Jan 30, 2027 to Mar 1 covers Jan 31 and Feb 28.
  const result = forecastCashflow([account("acct-a", 0)], [], Date.parse("2027-01-30T12:00:00-05:00"), 30, [income("end", "2026-10-31", 1_000)]);
  assert.deepEqual(dates(result, "inc-end"), ["2027-01-31", "2027-02-28"]);
});

test("income and bills share one running balance, bills first on the same day, and income is labelled income", () => {
  const bill = { id: "bill-rent", name: "Rent (example)", amountCents: 80_000, dueDate: "2026-11-25", recurrence: "monthly", accountId: "acct-a" };
  const result = forecastCashflow([account("acct-a", 50_000)], [bill], NOW, 30, [income("pay", "2026-11-25", 60_000)]);
  assert.deepEqual(result.events.map((event) => [event.date, event.kind, event.amountCents, event.balanceCents]), [
    ["2026-11-25", "bill", -80_000, -30_000],
    ["2026-11-25", "income", 60_000, 30_000],
  ]);
  assert.equal(result.endCents, 30_000);
  assert.deepEqual(result.lowest, { date: "2026-11-25", balanceCents: 30_000 }, "the lowest point is the end-of-day balance");
});

test("income with no amount, or landing outside cash, is listed as not counted", () => {
  const result = forecastCashflow(
    [account("acct-a", 20_000), account("acct-b", 9_999, { type: "brokerage", group: "Investments" })],
    [],
    NOW,
    30,
    [income("none", "2026-11-22", null), income("zero", "2026-11-22", 0), income("far", "2026-11-22", 7_000, { accountId: "acct-b" }), income("ok", "2026-11-23", 3_000)],
  );
  assert.deepEqual(result.unknowns.map((item) => [item.incomeId, item.kind]), [["inc-none", "amount"], ["inc-zero", "amount"], ["inc-far", "account"]]);
  assert.deepEqual(result.events.map((event) => event.incomeId), ["inc-ok"]);
  assert.equal(result.endCents, 23_000);
});

test("with no income the forecast is exactly what it was", () => {
  const bill = { id: "bill-rent", name: "Rent (example)", amountCents: 60_000, dueDate: "2026-11-25", recurrence: "monthly", accountId: "acct-a" };
  const accounts = [account("acct-a", 100_000)];
  const before = forecastCashflow(accounts, [bill], NOW);
  assert.deepEqual(forecastCashflow(accounts, [bill], NOW, 30, []), before);
  assert.deepEqual(forecastCashflow(accounts, [bill], NOW, 30, undefined), before);
  assert.equal(before.events.some((event) => "incomeId" in event), false);
});

const ACCOUNTS = [
  { id: "acct-a", name: "Checking (example)", type: "checking" },
  { id: "acct-card", name: "Card (example)", type: "credit card" },
  { id: "acct-hidden", name: "Old (example)", type: "checking", hiddenFromNetWorth: true },
];

test("income model: create, patch and delete validate like bills", () => {
  const good = { name: "Paycheck (example)", amountCents: 250_000, nextDate: "2026-11-27", recurrence: "biweekly", accountId: "acct-a" };
  const made = createIncome([], ACCOUNTS, good, NOW, 1);
  assert.equal(made.status, 201);
  assert.equal(made.body.accountName, "Checking (example)");
  assert.equal(made.body.upcoming, "2026-11-27");
  const refuse = (change, field) => {
    const result = createIncome([], ACCOUNTS, { ...good, ...change }, NOW, 1);
    assert.equal(result.status, 400, field);
    assert.equal(result.body.field, field);
    assert.deepEqual(result.income, []);
  };
  refuse({ name: "  " }, "name");
  refuse({ name: "x".repeat(81) }, "name");
  refuse({ amountCents: 0 }, "amount");
  refuse({ amountCents: 12.5 }, "amount");
  refuse({ amountCents: null }, "amount");
  refuse({ nextDate: "tomorrow" }, "nextDate");
  refuse({ nextDate: "2026-02-30" }, "nextDate");
  refuse({ recurrence: "daily" }, "recurrence");
  refuse({ accountId: "acct-card" }, "accountId");
  refuse({ accountId: "acct-hidden" }, "accountId");
  refuse({ accountId: "acct-nope" }, "accountId");
  const patched = patchIncome(made.income, ACCOUNTS, made.body.id, { amountCents: 260_000 }, NOW + 1);
  assert.equal(patched.status, 200);
  assert.equal(patched.body.amountCents, 260_000);
  assert.equal(patched.body.name, "Paycheck (example)");
  assert.equal(patchIncome(made.income, ACCOUNTS, made.body.id, { recurrence: "never" }, NOW).status, 400);
  assert.equal(patchIncome(made.income, ACCOUNTS, "inc-missing", {}, NOW).status, 404);
  assert.equal(deleteIncome(made.income, "inc-missing").status, 404);
  assert.equal(deleteIncome(made.income, made.body.id).income.length, 0);
});

async function journey(store, label) {
  assert.deepEqual((await store.financeIncome(NOW)).income, [], `${label}: starts empty`);
  const made = await store.financeCreateIncome({ name: "Paycheck (example)", amountCents: 250_000, nextDate: "2026-11-27", recurrence: "biweekly", accountId: "acct-checking" }, NOW);
  assert.equal(made.status, 201, `${label}: ${JSON.stringify(made.body)}`);
  const id = made.body.id;
  assert.match(id, /^inc-/);
  const listed = await store.financeIncome(NOW);
  assert.deepEqual(listed.income.map((item) => [item.id, item.name, item.amountCents, item.nextDate, item.recurrence, item.accountId, item.accountName]), [[id, "Paycheck (example)", 250_000, "2026-11-27", "biweekly", "acct-checking", "Everyday checking"]], label);
  assert.ok(listed.accounts.some((item) => item.id === "acct-checking"), label);
  assert.equal(listed.accounts.some((item) => item.id === "acct-card"), false, `${label}: debts are not offered`);

  const edited = await store.financePatchIncome(id, { name: "Paycheck renamed (example)", amountCents: 260_000, recurrence: "monthly" }, NOW + 1);
  assert.equal(edited.status, 200, label);
  const again = await store.financeIncome(NOW);
  assert.deepEqual(again.income.map((item) => [item.name, item.amountCents, item.recurrence]), [["Paycheck renamed (example)", 260_000, "monthly"]], label);

  const invalid = await store.financeCreateIncome({ name: "", amountCents: 1, nextDate: "2026-11-27", recurrence: "monthly", accountId: "acct-checking" }, NOW);
  assert.deepEqual([invalid.status, invalid.body.field], [400, "name"], label);
  assert.equal((await store.financeCreateIncome({ name: "Odd (example)", amountCents: 1, nextDate: "2026-11-27", recurrence: "monthly", accountId: "acct-card" }, NOW)).body.field, "accountId", label);
  assert.equal((await store.financePatchIncome("inc-missing", { amountCents: 5 }, NOW)).status, 404, label);
  assert.equal((await store.financePatchIncome(id, { nextDate: "nope" }, NOW)).status, 400, label);
  // An impossible date is a 400 naming the field, never a thrown RangeError that surfaces as a 503.
  for (const nextDate of ["2026-13-01", "2026-02-30", "2026-00-10", "2026-11-31"]) {
    const bad = await store.financeCreateIncome({ name: "Odd (example)", amountCents: 1, nextDate, recurrence: "monthly", accountId: "acct-checking" }, NOW);
    assert.deepEqual([bad.status, bad.body.field], [400, "nextDate"], `${label}: create ${nextDate}`);
    const badPatch = await store.financePatchIncome(id, { nextDate }, NOW);
    assert.deepEqual([badPatch.status, badPatch.body.field], [400, "nextDate"], `${label}: patch ${nextDate}`);
  }
  assert.equal((await store.financeIncome(NOW)).income.length, 1, `${label}: a refused date leaves the list alone`);

  // Other finance writes must not drop the list.
  await store.financeCreateBill({ name: "Power (example)", amountCents: 1_000, dueDate: "2026-11-28", recurrence: "monthly", accountId: "acct-checking", category: "utilities" }, NOW);
  assert.equal((await store.financeIncome(NOW)).income.length, 1, `${label}: kept after another write`);

  assert.equal((await store.financeDeleteIncome(id)).status, 200, label);
  assert.deepEqual((await store.financeIncome(NOW)).income, [], `${label}: delete removes it`);
  assert.equal((await store.financeDeleteIncome(id)).status, 404, label);
}

test("memory store: income round-trips", async () => {
  await journey(installMemoryFinance({}), "memory");
});

test("upstash store: income round-trips, persists across store instances, and uses one key", async () => {
  const fake = await startFakeUpstash();
  try {
    const env = { VERCEL_ENV: "preview" };
    const store = createUpstashStore({ url: fake.url, token: fake.token, env });
    await journey(store, "upstash");
    const made = await store.financeCreateIncome({ name: "Paycheck (example)", amountCents: 100, nextDate: "2026-11-27", recurrence: "weekly", accountId: "acct-checking" }, NOW);
    assert.equal(made.status, 201);
    const reopened = createUpstashStore({ url: fake.url, token: fake.token, env });
    assert.deepEqual((await reopened.financeIncome(NOW)).income.map((item) => item.id), [made.body.id]);
    const writes = fake.commands.filter((args) => args[0] === "SET" && String(args[1]).includes("income"));
    assert.ok(writes.length > 0);
    assert.ok(writes.every((args) => String(args[1]).endsWith("joehub:finance:income")), "one key");
  } finally {
    await fake.stop();
  }
});

test("libsql store: income round-trips and survives the bundle rewrite", async () => {
  const fake = await startFakeUpstash();
  const client = createClient({ url: ":memory:" });
  try {
    await migrateLibsql({ client, url: ":memory:", test: true });
    const sqlite = createRuntime(
      { NODE_ENV: "production", UPSTASH_REDIS_REST_URL: fake.url, UPSTASH_REDIS_REST_TOKEN: fake.token, JOEHUB_BACKEND_FINANCE: "sqlite", JOEHUB_LIBSQL_URL: "libsql://example.turso.io" },
      { financeClient: client },
    ).store;
    await sqlite.financeOverview(NOW);
    await journey(sqlite, "libsql");
    const made = await sqlite.financeCreateIncome({ name: "Paycheck (example)", amountCents: 100, nextDate: "2026-11-27", recurrence: "yearly", accountId: "acct-checking" }, NOW);
    assert.equal(made.status, 201);
    const row = await client.execute({ sql: "SELECT body FROM finance_blobs WHERE key = 'income'", args: [] });
    assert.equal(JSON.parse(String(row.rows[0].body)).length, 1);
  } finally {
    client.close();
    await fake.stop();
  }
});
