import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@libsql/client";
import { installMemoryFinance } from "../lib/finance.mjs";
import {
  handleFinanceCreateIncome,
  handleFinanceCreateSetAside,
  handleFinanceDeleteIncome,
  handleFinanceDeleteSetAside,
  handleFinancePatchSetAside,
  handleFinanceSetAsides,
} from "../lib/api.mjs";
import { createLimiter } from "../lib/ratelimit.mjs";
import { seal } from "../lib/sessions.mjs";
import { createSetAside, deleteSetAside, earnedCents, freezeForIncome, heldCents, paydaysBetween, patchSetAside, rebaseForIncomeEdit, setAsideSnapshot, setAsideTotals } from "../lib/set-asides.mjs";
import { createRuntime } from "../lib/store.mjs";
import { createUpstashStore } from "../lib/store-upstash.mjs";
import { migrateLibsql } from "../scripts/libsql-migrate.mjs";
import { startFakeUpstash } from "./support/fakes.mjs";

// AC + SD. Fictional income and set-asides only. "Now" is Fri Nov 20, 2026, 12:00 ET.
const NOW = Date.parse("2026-11-20T12:00:00-05:00");
const at = (ymd) => Date.parse(`${ymd}T12:00:00-05:00`);

const BIWEEKLY = { id: "inc-bi", name: "Paycheck (example)", amountCents: 250_000, nextDate: "2026-11-06", recurrence: "biweekly", accountId: "acct-a" };
const MONTHLY = { id: "inc-mo", name: "Stipend (example)", amountCents: 100_000, nextDate: "2026-01-31", recurrence: "monthly", accountId: "acct-a" };
const INCOME = [BIWEEKLY, MONTHLY];

function make(extra = {}, now = NOW) {
  const result = createSetAside([], INCOME, { name: "Trip (example)", perPaydayCents: 10_000, incomeId: "inc-bi", startDate: "2026-11-06", ...extra }, now, 1);
  assert.equal(result.status, 201, JSON.stringify(result.body));
  return result.setAsides[0];
}

test("paydays are counted from the stored date in both directions, on payday boundaries", () => {
  // Biweekly from Nov 6: Oct 23, Nov 6, Nov 20, Dec 4.
  assert.equal(paydaysBetween(BIWEEKLY, "2026-11-06", "2026-11-20"), 2, "both ends count");
  assert.equal(paydaysBetween(BIWEEKLY, "2026-11-20", "2026-11-20"), 1, "today is a payday");
  assert.equal(paydaysBetween(BIWEEKLY, "2026-11-21", "2026-12-03"), 0, "between paydays");
  assert.equal(paydaysBetween(BIWEEKLY, "2026-11-21", "2026-12-04"), 1);
  assert.equal(paydaysBetween(BIWEEKLY, "2026-10-01", "2026-11-05"), 2, "before the stored date still counts: Oct 9 and Oct 23, not Nov 6");
  assert.equal(paydaysBetween(BIWEEKLY, "2026-11-21", "2026-11-20"), 0, "start after today");
  assert.equal(paydaysBetween({ ...BIWEEKLY, recurrence: "weekly" }, "2026-11-06", "2026-11-20"), 3);
  // Monthly on the 31st lands on the last day of shorter months.
  assert.equal(paydaysBetween(MONTHLY, "2026-01-31", "2026-02-27"), 1);
  assert.equal(paydaysBetween(MONTHLY, "2026-02-28", "2026-02-28"), 1, "Feb 28 is the Jan 31 payday's month-end");
  assert.equal(paydaysBetween(MONTHLY, "2026-03-01", "2026-04-29"), 1, "Mar 31 only; Apr 30 is after");
  assert.equal(paydaysBetween(MONTHLY, "2026-03-01", "2026-04-30"), 2);
  assert.equal(paydaysBetween(MONTHLY, "2025-12-01", "2026-01-30"), 1, "Dec 31, 2025");
  assert.equal(paydaysBetween({ ...MONTHLY, recurrence: "yearly" }, "2026-01-01", "2028-12-31"), 3);
  assert.equal(paydaysBetween({ ...MONTHLY, recurrence: "daily" }, "2026-01-01", "2028-12-31"), 0);
  assert.equal(paydaysBetween(null, "2026-01-01", "2026-12-31"), 0);
});

test("held amount: today a payday, a start date after today, biweekly and monthly", () => {
  const item = make();
  // Nov 6 and Nov 20 are paydays and today is Nov 20: both count.
  assert.equal(heldCents(item, BIWEEKLY, "2026-11-20"), 20_000);
  assert.equal(heldCents(item, BIWEEKLY, "2026-11-19"), 10_000, "the day before a payday");
  assert.equal(heldCents(item, BIWEEKLY, "2026-11-06"), 10_000, "the start date is itself a payday");
  assert.equal(heldCents(item, BIWEEKLY, "2026-11-05"), 0, "before the start date");
  assert.equal(heldCents(item, BIWEEKLY, "2026-12-04"), 30_000);
  const later = make({ startDate: "2026-11-21" });
  assert.equal(heldCents(later, BIWEEKLY, "2026-11-20"), 0, "starts after today: nothing yet");
  assert.equal(heldCents(later, BIWEEKLY, "2026-12-04"), 10_000, "the Dec 4 payday is its first");
  const monthly = make({ incomeId: "inc-mo", startDate: "2026-01-31", perPaydayCents: 5_000 });
  // Jan 31, Feb 28, Mar 31, Apr 30, May 31, Jun 30, Jul 31, Aug 31, Sep 30, Oct 31, Nov 30: ten by Nov 20.
  assert.equal(heldCents(monthly, MONTHLY, "2026-11-20"), 50_000);
  assert.equal(heldCents(monthly, MONTHLY, "2026-11-30"), 55_000);
});

test("used beyond what was earned floors at 0, and the next paydays pay it back", () => {
  // A stored row whose used total is past what was earned (it cannot be spent into, but the math must still hold).
  const row = { ...make(), usedCents: 25_000 };
  assert.equal(heldCents(row, BIWEEKLY, "2026-11-20"), 0);
  assert.equal(heldCents(row, BIWEEKLY, "2026-12-04"), 5_000, "30,000 earned by Dec 4, 25,000 used");
  assert.equal(heldCents(row, BIWEEKLY, "2026-12-03"), 0);
  assert.equal(earnedCents(row, BIWEEKLY, "2026-11-20"), 20_000);
});

test("a spend is capped at what is held: equal is accepted, one more is refused, and nothing is saved", () => {
  const item = make();
  const over = patchSetAside([item], INCOME, item.id, { spendCents: 20_001 }, NOW);
  assert.equal(over.status, 400);
  assert.equal(over.body.field, "spendCents");
  assert.equal(over.body.detail, "That is more than is set aside ($200)");
  assert.deepEqual(over.setAsides, [item], "nothing saved on a refusal");
  assert.equal(patchSetAside([item], INCOME, item.id, { spendCents: 20_000, name: "Renamed (example)" }, NOW).setAsides[0].name, "Renamed (example)");
  const exact = patchSetAside([item], INCOME, item.id, { spendCents: 20_000 }, NOW);
  assert.equal(exact.status, 200);
  assert.deepEqual([exact.body.heldCents, exact.body.usedCents], [0, 20_000]);
  const again = patchSetAside(exact.setAsides, INCOME, item.id, { spendCents: 1 }, NOW);
  assert.equal(again.status, 400);
  assert.equal(again.body.detail, "That is more than is set aside ($0)");
  const cents = patchSetAside([{ ...item, usedCents: 17_550 }], INCOME, item.id, { spendCents: 2_451 }, NOW);
  assert.equal(cents.body.detail, "That is more than is set aside ($24.50)");
  // A mixed body that overspends changes nothing, not even the name.
  assert.equal(patchSetAside([item], INCOME, item.id, { name: "Nope (example)", spendCents: 99_999 }, NOW).status, 400);
  // Undo is unaffected.
  assert.equal(patchSetAside(exact.setAsides, INCOME, item.id, { spendCents: -20_000 }, NOW).body.heldCents, 20_000);
});

test("changing an income's repeat or date keeps what its set-asides held, then grows on the new schedule", () => {
  const item = make();
  const other = createSetAside([item], INCOME, { name: "Fund (example)", perPaydayCents: 100, incomeId: "inc-mo", startDate: "2026-11-01" }, NOW, 2).setAsides;
  const weekly = { ...BIWEEKLY, recurrence: "weekly" };
  const edited = rebaseForIncomeEdit(other, BIWEEKLY, weekly, at("2026-11-27"));
  const row = edited.find((entry) => entry.id === item.id);
  assert.equal(heldCents(row, weekly, "2026-11-27"), 20_000, "Nov 6 and Nov 20 held, and nothing moves at the edit");
  assert.equal(row.carriedCents, 20_000);
  assert.equal(row.periodStart, "2026-11-28", "the new schedule counts from tomorrow");
  assert.equal(heldCents(row, weekly, "2026-11-26"), 20_000, "held is the same the day before");
  assert.equal(heldCents(row, weekly, "2026-12-04"), 30_000, "weekly from here: Nov 27 and Dec 4");
  assert.equal(heldCents(row, weekly, "2026-12-11"), 40_000);
  assert.equal(edited.find((entry) => entry.incomeId === "inc-mo"), other[1], "another income's set-aside is untouched");
  // Held right after the edit equals held right before it, with spending in the mix.
  const spent = patchSetAside([item], INCOME, item.id, { spendCents: 5_000 }, NOW).setAsides;
  const before = heldCents(spent[0], BIWEEKLY, "2026-11-27");
  const monthly = { ...BIWEEKLY, recurrence: "monthly", nextDate: "2026-11-30" };
  const moved = rebaseForIncomeEdit(spent, BIWEEKLY, monthly, at("2026-11-27"));
  assert.equal(heldCents(moved[0], monthly, "2026-11-27"), before, "unchanged by the move itself");
  assert.equal(heldCents(moved[0], monthly, "2026-11-30"), before + 10_000, "then Nov 30 on the new date");
  // An amount-only income edit changes nothing, and neither does a missing set-aside list.
  assert.equal(rebaseForIncomeEdit(other, BIWEEKLY, { ...BIWEEKLY, amountCents: 1 }, NOW), other);
  assert.equal(rebaseForIncomeEdit(undefined, BIWEEKLY, weekly, NOW), undefined);
  // A frozen set-aside is left alone.
  const frozen = freezeForIncome([item], BIWEEKLY, NOW);
  assert.equal(rebaseForIncomeEdit(frozen, BIWEEKLY, weekly, NOW), frozen);
});

test("spent from it raises used, and Undo puts it back", () => {
  const item = make();
  const first = patchSetAside([item], INCOME, item.id, { spendCents: 7_500 }, NOW);
  assert.equal(first.body.heldCents, 12_500);
  const undone = patchSetAside(first.setAsides, INCOME, item.id, { spendCents: -7_500 }, NOW);
  assert.equal(undone.status, 200);
  assert.equal(undone.body.heldCents, 20_000);
  assert.equal(undone.body.usedCents, 0);
  const refuse = (change) => patchSetAside(first.setAsides, INCOME, item.id, change, NOW);
  assert.equal(refuse({ spendCents: -7_501 }).status, 400, "cannot undo more than was spent");
  assert.equal(refuse({ spendCents: 0 }).status, 400);
  assert.equal(refuse({ spendCents: 1.5 }).status, 400);
  assert.equal(refuse({ spendCents: "5" }).status, 400);
  assert.equal(refuse({ spendCents: Number.MAX_SAFE_INTEGER }).status, 400);
  assert.equal(refuse({ spendCents: Number.MAX_SAFE_INTEGER + 2 }).status, 400);
});

test("editing the amount mid-way keeps what was held and counts the new amount from today", () => {
  const item = make();
  // Edit on Fri Nov 27 (not a payday): Nov 6 and Nov 20 earned 10,000 each at the old amount.
  const edited = patchSetAside([item], INCOME, item.id, { perPaydayCents: 30_000 }, at("2026-11-27"));
  assert.equal(edited.status, 200);
  assert.equal(edited.body.heldCents, 20_000, "held is unchanged by the edit itself");
  const row = edited.setAsides[0];
  assert.equal(row.carriedCents, 20_000);
  assert.equal(row.periodStart, "2026-11-27");
  assert.equal(row.startDate, "2026-11-06", "the start date stays as it was");
  assert.equal(heldCents(row, BIWEEKLY, "2026-12-04"), 50_000, "Dec 4 earns the new 30,000");
  assert.equal(heldCents(row, BIWEEKLY, "2026-12-18"), 80_000);
  // The same amount again, or only a rename, does not start a period.
  const same = patchSetAside(edited.setAsides, INCOME, item.id, { perPaydayCents: 30_000, name: "Trip renamed (example)" }, at("2026-12-01"));
  assert.equal(same.setAsides[0].carriedCents, 20_000);
  assert.equal(same.setAsides[0].periodStart, "2026-11-27");
  assert.equal(same.body.name, "Trip renamed (example)");
});

test("editing on a payday counts that payday at the new amount, once; two edits in a day agree", () => {
  const item = make();
  const first = patchSetAside([item], INCOME, item.id, { perPaydayCents: 40_000 }, NOW);
  // Nov 6 at the old amount (carried), Nov 20 at the new one.
  assert.equal(first.body.heldCents, 10_000 + 40_000);
  const second = patchSetAside(first.setAsides, INCOME, item.id, { perPaydayCents: 5_000 }, NOW);
  assert.equal(second.body.heldCents, 10_000 + 5_000, "the second edit replaces the first day's amount");
});

test("editing before the start date keeps the start date; editing after the income is gone changes nothing earned", () => {
  const later = make({ startDate: "2026-12-04" });
  const edited = patchSetAside([later], INCOME, later.id, { perPaydayCents: 1_000 }, NOW);
  assert.equal(edited.setAsides[0].periodStart, "2026-12-04");
  assert.equal(edited.setAsides[0].carriedCents, 0);
  assert.equal(edited.body.heldCents, 0);
  assert.equal(heldCents(edited.setAsides[0], BIWEEKLY, "2026-12-04"), 1_000);
});

test("deleting the income freezes the set-asides that followed it", () => {
  const item = make();
  const other = createSetAside([item], INCOME, { name: "Fund (example)", perPaydayCents: 100, incomeId: "inc-mo", startDate: "2026-11-01" }, NOW, 2).setAsides;
  const frozen = freezeForIncome(other, BIWEEKLY, NOW);
  const rows = Object.fromEntries(frozen.map((row) => [row.incomeId, row]));
  assert.equal(rows["inc-bi"].incomeRemoved, true);
  assert.equal(rows["inc-bi"].carriedCents, 20_000);
  assert.equal(rows["inc-mo"].incomeRemoved, undefined, "another income's set-aside is untouched");
  // With the income gone nothing more is earned, however much time passes, and the figure is still shown.
  assert.equal(heldCents(frozen[0], null, "2027-06-01"), 20_000);
  const snapshot = setAsideSnapshot(frozen, [MONTHLY], [], at("2027-06-01"));
  const shown = snapshot.setAsides.find((row) => row.id === item.id);
  assert.deepEqual([shown.incomeRemoved, shown.heldCents, shown.incomeName], [true, 20_000, ""]);
  assert.equal(freezeForIncome(frozen, BIWEEKLY, at("2027-06-01")), frozen, "freezing again changes nothing");
  assert.equal(freezeForIncome(undefined, BIWEEKLY, NOW), undefined);
  // A set-aside whose income is simply missing is read the same way, without a freeze.
  assert.equal(setAsideSnapshot([item], [], [], NOW).setAsides[0].incomeRemoved, true);
  // Spending still works on a frozen one.
  const spent = patchSetAside(frozen, [MONTHLY], item.id, { spendCents: 5_000 }, NOW);
  assert.equal(spent.body.heldCents, 15_000);
});

function account(id, balanceCents, extra = {}) {
  return { id, name: `${id} (example)`, type: "checking", group: "Banking", balanceCents, balanceAsOf: "2026-11-20T15:00:00.000Z", stale: false, closed: false, hiddenFromNetWorth: false, ...extra };
}

test("totals: available is cash minus set aside, may go negative, and counts the forecast's cash", () => {
  const accounts = [
    account("acct-a", 100_000),
    account("acct-b", 50_000, { type: "savings" }),
    account("acct-brokerage", 900_000, { type: "brokerage", group: "Investments" }),
    account("acct-closed", 7_000, { closed: true }),
    account("acct-hidden", 8_000, { hiddenFromNetWorth: true, group: "Hidden" }),
    account("acct-card", 20_000, { type: "credit card", group: "Cards" }),
  ];
  const held = [{ heldCents: 40_000 }, { heldCents: 25_000 }];
  assert.deepEqual(setAsideTotals(held, accounts), { cashCents: 150_000, setAsideCents: 65_000, availableCents: 85_000, noCash: false, stale: false, staleSince: null, staleAccounts: [] });
  assert.equal(setAsideTotals([{ heldCents: 200_000 }], accounts).availableCents, -50_000, "negative is shown as it is");
  assert.equal(setAsideTotals([], accounts).availableCents, 150_000, "nothing set aside");
  const none = setAsideTotals([{ heldCents: 5 }], []);
  assert.deepEqual([none.cashCents, none.availableCents, none.noCash], [0, -5, true]);
});

test("totals: any stale cash balance marks the figures not live, with the oldest stale date", () => {
  const accounts = [
    account("acct-a", 100_000, { stale: true, balanceAsOf: "2026-11-11T11:42:00.000Z" }),
    account("acct-b", 50_000, { stale: true, balanceAsOf: "2026-11-08T14:14:00.000Z", type: "savings" }),
    account("acct-c", 10_000),
    account("acct-brokerage", 1_000, { type: "brokerage", group: "Investments", stale: true, balanceAsOf: "2026-01-01T00:00:00.000Z" }),
  ];
  const totals = setAsideTotals([], accounts);
  assert.equal(totals.stale, true);
  assert.equal(totals.staleSince, "2026-11-08T14:14:00.000Z", "a stale investment does not count");
  assert.deepEqual(totals.staleAccounts, ["acct-a (example)", "acct-b (example)"]);
  assert.equal(totals.cashCents, 160_000, "the figures are still the last saved ones");
});

test("validation: name, cents, dates and the income are checked strictly", () => {
  const good = { name: "Trip (example)", perPaydayCents: 10_000, incomeId: "inc-bi", startDate: "2026-11-06" };
  const made = createSetAside([], INCOME, good, NOW, 1);
  assert.equal(made.status, 201);
  assert.match(made.body.id, /^sa-/);
  assert.equal(createSetAside([], INCOME, { ...good, perPaydayCents: 0 }, NOW, 1).status, 201, "zero is a whole number of cents");
  const refuse = (change, field) => {
    const result = createSetAside([], INCOME, { ...good, ...change }, NOW, 1);
    assert.equal(result.status, 400, JSON.stringify(change));
    assert.equal(result.body.field, field, JSON.stringify(change));
    assert.deepEqual(result.setAsides, []);
  };
  refuse({ name: "  " }, "name");
  refuse({ name: "x".repeat(61) }, "name");
  assert.equal(createSetAside([], INCOME, { ...good, name: "x".repeat(60) }, NOW, 1).status, 201);
  refuse({ perPaydayCents: -1 }, "perPaydayCents");
  refuse({ perPaydayCents: 1.5 }, "perPaydayCents");
  refuse({ perPaydayCents: "100" }, "perPaydayCents");
  refuse({ perPaydayCents: null }, "perPaydayCents");
  refuse({ perPaydayCents: Number.NaN }, "perPaydayCents");
  refuse({ perPaydayCents: Number.MAX_SAFE_INTEGER }, "perPaydayCents");
  refuse({ perPaydayCents: 2 ** 53 }, "perPaydayCents");
  refuse({ startDate: "tomorrow" }, "startDate");
  refuse({ startDate: "2026-02-30" }, "startDate");
  refuse({ startDate: "2026-1-5" }, "startDate");
  refuse({ startDate: null }, "startDate");
  refuse({ incomeId: "inc-nope" }, "incomeId");
  refuse({ incomeId: "" }, "incomeId");
  assert.equal(createSetAside([], INCOME, null, NOW, 1).status, 400);
  assert.equal(createSetAside([], INCOME, [], NOW, 1).status, 400);
  const item = made.setAsides[0];
  const patch = (change) => patchSetAside([item], INCOME, item.id, change, NOW);
  assert.equal(patch({ name: "" }).status, 400);
  assert.equal(patch({ name: "y".repeat(61) }).status, 400);
  assert.equal(patch({ perPaydayCents: -5 }).status, 400);
  assert.equal(patch({ perPaydayCents: 2.5 }).status, 400);
  assert.equal(patch({ perPaydayCents: Number.MAX_SAFE_INTEGER }).status, 400);
  assert.equal(patch({ perPaydayCents: 500 }).status, 200);
  assert.equal(patchSetAside([item], INCOME, "sa-missing", {}, NOW).status, 404);
  assert.equal(patchSetAside([item], INCOME, "nope", {}, NOW).status, 404);
  assert.equal(deleteSetAside([item], "sa-missing").status, 404);
  assert.equal(deleteSetAside([item], item.id).setAsides.length, 0);
  // Two created in the same millisecond never share an id.
  const twice = createSetAside(made.setAsides, INCOME, good, NOW, 1);
  assert.notEqual(twice.body.id, item.id);
});

// ---- Stores ----

async function journey(store, label) {
  const empty = await store.financeSetAsideRows();
  assert.deepEqual(empty.setAsides, [], `${label}: starts empty`);
  const noIncome = await store.financeCreateSetAside({ name: "Trip (example)", perPaydayCents: 100, incomeId: "inc-none", startDate: "2026-11-06" }, NOW);
  assert.deepEqual([noIncome.status, noIncome.body.field], [400, "incomeId"], label);

  const pay = await store.financeCreateIncome({ name: "Paycheck (example)", amountCents: 250_000, nextDate: "2026-11-06", recurrence: "biweekly", accountId: "acct-checking" }, NOW);
  assert.equal(pay.status, 201, label);
  const made = await store.financeCreateSetAside({ name: "Trip (example)", perPaydayCents: 10_000, incomeId: pay.body.id, startDate: "2026-11-06" }, NOW);
  assert.equal(made.status, 201, `${label}: ${JSON.stringify(made.body)}`);
  assert.equal(made.body.heldCents, 20_000, label);
  const id = made.body.id;
  const rows = await store.financeSetAsideRows();
  assert.deepEqual(rows.setAsides.map((row) => [row.id, row.name, row.perPaydayCents, row.incomeId, row.startDate, row.usedCents, row.carriedCents]), [[id, "Trip (example)", 10_000, pay.body.id, "2026-11-06", 0, 0]], label);

  const spent = await store.financePatchSetAside(id, { spendCents: 4_000 }, NOW);
  assert.deepEqual([spent.status, spent.body.heldCents], [200, 16_000], label);
  assert.equal((await store.financePatchSetAside(id, { spendCents: -4_000 }, NOW)).body.heldCents, 20_000, `${label}: undo`);
  assert.equal((await store.financePatchSetAside(id, { spendCents: 4_000 }, NOW)).status, 200, label);
  assert.equal((await store.financePatchSetAside(id, { perPaydayCents: 30_000 }, at("2026-11-27"))).body.heldCents, 16_000, `${label}: an edit keeps what was held`);
  assert.equal((await store.financePatchSetAside(id, { name: "" }, NOW)).status, 400, label);
  assert.equal((await store.financePatchSetAside("sa-missing", { name: "x" }, NOW)).status, 404, label);
  const after = (await store.financeSetAsideRows()).setAsides[0];
  assert.deepEqual([after.usedCents, after.carriedCents, after.periodStart, after.perPaydayCents], [4_000, 20_000, "2026-11-27", 30_000], label);

  // An income repeat change keeps what the set-aside held, in the same write, then grows on the new schedule.
  const heldAt = async (ymd) => setAsideSnapshot((await store.financeSetAsideRows()).setAsides, (await store.financeSetAsideRows()).income, [], at(ymd)).setAsides[0].heldCents;
  const beforeEdit = await heldAt("2026-11-27");
  assert.equal((await store.financePatchIncome(pay.body.id, { amountCents: 260_000 }, at("2026-11-27"))).status, 200, label);
  assert.equal((await store.financeSetAsideRows()).setAsides[0].periodStart, "2026-11-27", `${label}: an amount-only income edit changes nothing`);
  assert.equal((await store.financePatchIncome(pay.body.id, { recurrence: "weekly" }, at("2026-11-27"))).status, 200, label);
  assert.equal(await heldAt("2026-11-27"), beforeEdit, `${label}: held is the same right after a cadence change`);
  assert.equal(await heldAt("2026-12-04"), beforeEdit + 30_000, `${label}: then it grows on the new schedule`);
  assert.equal((await store.financePatchIncome(pay.body.id, { recurrence: "biweekly" }, at("2026-11-27"))).status, 200, label);

  // Other finance writes must not drop the list.
  await store.financeCreateBill({ name: "Power (example)", amountCents: 1_000, dueDate: "2026-11-28", recurrence: "monthly", accountId: "acct-checking", category: "utilities" }, NOW);
  assert.equal((await store.financeSetAsideRows()).setAsides.length, 1, `${label}: kept after another write`);

  // Deleting the income freezes the set-aside, at the figure it held, in the same write.
  assert.equal((await store.financeDeleteIncome(pay.body.id, at("2026-12-10"))).status, 200, label);
  const frozen = (await store.financeSetAsideRows()).setAsides[0];
  assert.equal(frozen.incomeRemoved, true, label);
  // Nov 6 and Nov 20 at 10,000, then Dec 4 at the edited 30,000, before the income was deleted on Dec 10.
  assert.equal(frozen.carriedCents, 50_000, label);
  const view = setAsideSnapshot([frozen], [], [], at("2027-03-01")).setAsides[0];
  assert.deepEqual([view.incomeRemoved, view.heldCents], [true, 46_000], label);

  assert.equal((await store.financeDeleteSetAside(id)).status, 200, label);
  assert.deepEqual((await store.financeSetAsideRows()).setAsides, [], `${label}: delete removes it`);
  assert.equal((await store.financeDeleteSetAside(id)).status, 404, label);
}

test("memory store: set-asides round-trip", async () => {
  await journey(installMemoryFinance({}), "memory");
});

test("upstash store: set-asides round-trip, persist across store instances, and use one key", async () => {
  const fake = await startFakeUpstash();
  try {
    const env = { VERCEL_ENV: "preview" };
    const store = createUpstashStore({ url: fake.url, token: fake.token, env });
    await journey(store, "upstash");
    const pay = await store.financeCreateIncome({ name: "Paycheck (example)", amountCents: 100, nextDate: "2026-11-27", recurrence: "weekly", accountId: "acct-checking" }, NOW);
    const made = await store.financeCreateSetAside({ name: "Fund (example)", perPaydayCents: 100, incomeId: pay.body.id, startDate: "2026-11-27" }, NOW);
    assert.equal(made.status, 201);
    const reopened = createUpstashStore({ url: fake.url, token: fake.token, env });
    assert.deepEqual((await reopened.financeSetAsideRows()).setAsides.map((row) => row.id), [made.body.id]);
    const writes = fake.commands.filter((args) => args[0] === "SET" && String(args[1]).includes("set-asides"));
    assert.ok(writes.length > 0);
    assert.ok(writes.every((args) => String(args[1]).endsWith("joehub:finance:set-asides")), "one key");
  } finally {
    await fake.stop();
  }
});

test("libsql store: set-asides round-trip and survive the bundle rewrite", async () => {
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
    const pay = await sqlite.financeCreateIncome({ name: "Paycheck (example)", amountCents: 100, nextDate: "2026-11-27", recurrence: "yearly", accountId: "acct-checking" }, NOW);
    const made = await sqlite.financeCreateSetAside({ name: "Fund (example)", perPaydayCents: 100, incomeId: pay.body.id, startDate: "2026-11-27" }, NOW);
    assert.equal(made.status, 201);
    const row = await client.execute({ sql: "SELECT body FROM finance_blobs WHERE key = 'set-asides'", args: [] });
    assert.equal(JSON.parse(String(row.rows[0].body)).length, 1);
    // Another write rewrites the whole bundle; the blob comes back.
    await sqlite.financeCreateBill({ name: "Power (example)", amountCents: 1_000, dueDate: "2026-11-28", recurrence: "monthly", accountId: "acct-checking", category: "utilities" }, NOW);
    const again = await client.execute({ sql: "SELECT body FROM finance_blobs WHERE key = 'set-asides'", args: [] });
    assert.equal(JSON.parse(String(again.rows[0].body)).length, 1);
  } finally {
    client.close();
    await fake.stop();
  }
});

// ---- Routes ----

const SECRET = "set-aside-route-secret";
const IP = "203.0.113.46";

function headersFor(cookie) {
  return { get: (name) => (String(name || "").toLowerCase() === "cookie" && cookie ? `joehub_session=${cookie}` : "") };
}

function request(body, url = "https://joehub.test/api/finance/set-asides") {
  return { url, json: async () => body };
}

test("set-aside routes need a session, validate bodies, and report available vs set aside", async () => {
  const fake = await startFakeUpstash();
  try {
    const env = { NODE_ENV: "production", JOEHUB_SESSION_SECRET: SECRET };
    const runtime = createRuntime({ ...env, UPSTASH_REDIS_REST_URL: fake.url, UPSTASH_REDIS_REST_TOKEN: fake.token });
    const store = runtime.store;
    const session = { id: "session-set-aside", deviceId: "device-set-aside", createdAt: NOW, expiresAt: NOW + 14 * 24 * 60 * 60 * 1000, revoked: false, owner: "owner-subject", label: "browser" };
    await store.putSession(session, NOW);
    const cookie = seal(SECRET, session.id);
    const limiter = createLimiter(200);
    const asOf = "?asOf=2026-11-20T12:00:00-05:00";
    const url = `https://joehub.test/api/finance/set-asides${asOf}`;

    assert.equal((await handleFinanceSetAsides(headersFor(""), env, store, limiter, NOW, IP, url)).status, 401);
    assert.equal((await handleFinanceCreateSetAside(headersFor(""), env, store, limiter, NOW, IP, request({}, url))).status, 401);

    const empty = await handleFinanceSetAsides(headersFor(cookie), env, store, limiter, NOW, IP, url);
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.body.setAsides, []);
    // The synthetic cash: checking, savings and the cash reserve (the hidden account is not cash).
    assert.equal(empty.body.totals.cashCents, 247_236 + 840_000 + 160_000);
    assert.equal(empty.body.totals.availableCents, empty.body.totals.cashCents);
    assert.equal(empty.body.totals.stale, true, "the synthetic ledger balances are older than Nov 20");
    assert.match(empty.body.totals.staleSince, /^2026-11-08/);

    const income = await handleFinanceCreateIncome(headersFor(cookie), env, store, limiter, NOW, IP, request({ name: "Paycheck (example)", amountCents: 100_000, nextDate: "2026-11-06", recurrence: "biweekly", accountId: "acct-checking" }, url));
    assert.equal(income.status, 201);

    const post = (body) => handleFinanceCreateSetAside(headersFor(cookie), env, store, limiter, NOW, IP, request(body, url));
    const good = { name: "Trip (example)", perPaydayCents: 10_000, incomeId: income.body.id, startDate: "2026-11-06" };
    assert.equal((await post({ ...good, perPaydayCents: -1 })).body.field, "perPaydayCents");
    assert.equal((await post({ ...good, perPaydayCents: 1.5 })).status, 400);
    assert.equal((await post({ ...good, name: "n".repeat(61) })).body.field, "name");
    assert.equal((await post({ ...good, startDate: "2026-13-01" })).body.field, "startDate");
    assert.equal((await post({ ...good, incomeId: "inc-none" })).body.field, "incomeId");
    assert.equal((await handleFinanceCreateSetAside(headersFor(cookie), env, store, limiter, NOW, IP, { url, json: async () => { throw new Error("bad json"); } })).status, 400);
    const made = await post(good);
    assert.equal(made.status, 201);

    const listed = await handleFinanceSetAsides(headersFor(cookie), env, store, limiter, NOW, IP, url);
    assert.deepEqual([listed.body.setAsides.length, listed.body.totals.setAsideCents, listed.body.totals.availableCents], [1, 20_000, listed.body.totals.cashCents - 20_000]);
    assert.deepEqual(listed.body.incomes.map((row) => row.id), [income.body.id]);

    const patch = (body) => handleFinancePatchSetAside(made.body.id, headersFor(cookie), env, store, limiter, NOW, IP, request(body, url));
    assert.equal((await patch({ spendCents: 5_000 })).body.heldCents, 15_000);
    assert.equal((await patch({ spendCents: -5_000 })).body.heldCents, 20_000);
    assert.equal((await patch({ spendCents: -1 })).status, 400);
    assert.equal((await handleFinancePatchSetAside("sa-missing", headersFor(cookie), env, store, limiter, NOW, IP, request({ name: "x" }, url))).status, 404);

    // Deleting the income keeps the set-aside at what it held.
    assert.equal((await handleFinanceDeleteIncome(income.body.id, headersFor(cookie), env, store, limiter, NOW, IP, url)).status, 200);
    const frozen = await handleFinanceSetAsides(headersFor(cookie), env, store, limiter, NOW, IP, `https://joehub.test/api/finance/set-asides?asOf=${encodeURIComponent("2027-01-15T12:00:00-05:00")}`);
    assert.deepEqual([frozen.body.setAsides[0].incomeRemoved, frozen.body.setAsides[0].heldCents], [true, 20_000]);

    assert.equal((await handleFinanceDeleteSetAside(made.body.id, headersFor(cookie), env, store, limiter, NOW, IP)).status, 200);
    assert.equal((await handleFinanceDeleteSetAside(made.body.id, headersFor(cookie), env, store, limiter, NOW, IP)).status, 404);
  } finally {
    await fake.stop();
  }
});
