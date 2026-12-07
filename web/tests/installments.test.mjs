import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@libsql/client";
import { billDone, billLine, billsView, endLabel, monthlyCents, nextAutopay } from "../lib/bills-view.mjs";
import { createBill, patchBill, projectBills, setBillPaid, unlinkOwed } from "../lib/bills.mjs";
import { forecastCashflow } from "../lib/forecast.mjs";
import { accountGroup, installMemoryFinance } from "../lib/finance.mjs";
import { createRuntime } from "../lib/store.mjs";
import { createUpstashStore } from "../lib/store-upstash.mjs";
import { migrateLibsql } from "../scripts/libsql-migrate.mjs";
import { startFakeUpstash } from "./support/fakes.mjs";

// BB: installments (an end, a schedule and an Owed debt to pay off). Fictional figures only.
const NOW = Date.parse("2026-11-20T12:00:00-05:00");
const TODAY = "2026-11-20";
const SEEDED = { NODE_ENV: "production" };

const ACCOUNTS = [
  { id: "acct-checking", name: "Everyday checking", type: "checking", group: "Banking", balanceCents: 500_000 },
  { id: "acct-owed", name: "Furniture plan (example)", type: "owed", group: accountGroup("owed"), balanceCents: 25_000, nextDue: "2026-11-25" },
];

function bill(extra = {}) {
  return { id: "bill-a", name: "Furniture installment (example)", amountCents: 10_000, dueDate: "2026-11-20", recurrence: "monthly", category: null, accountId: "acct-checking", paid: false, paidOn: null, sort: 1, ...extra };
}

test("every 2 weeks steps 14 days from the stored date", () => {
  assert.equal(nextAutopay(bill({ recurrence: "biweekly", dueDate: "2026-11-01" }), TODAY), "2026-11-29");
  assert.equal(nextAutopay(bill({ recurrence: "biweekly", dueDate: "2026-11-20" }), TODAY), "2026-11-20");
  const created = createBill([], ACCOUNTS, { name: "Gym plan", amountCents: 3000, dueDate: "2026-11-20", recurrence: "biweekly", accountId: "acct-checking" }, NOW);
  assert.equal(created.status, 201);
  assert.equal(created.body.recurrence, "biweekly");
  assert.equal(created.body.dueLabel.includes("Every 2 weeks"), true);
  assert.equal(setBillPaid(created.bills, [], ACCOUNTS, created.body.id, true, NOW).bills[0].dueDate, "2026-11-20");
  const later = projectBills(setBillPaid(created.bills, [], ACCOUNTS, created.body.id, true, NOW).bills, Date.parse("2026-12-08T12:00:00-05:00"));
  assert.equal(later.bills[0].dueDate, "2026-12-04", "a paid bill rolls 14 days");
});

test("a biweekly bill costs 26 payments a year in the monthly figure", () => {
  assert.equal(monthlyCents([bill({ recurrence: "biweekly", amountCents: 12_000 })], TODAY), 26_000);
});

test("endsAfter counts down on paid and reads Done at 0, still listed", () => {
  let bills = [bill({ endsAfter: 2 })];
  assert.equal(endLabel(bills[0], TODAY), "2 left");
  const first = setBillPaid(bills, [], ACCOUNTS, "bill-a", true, NOW);
  assert.equal(first.bills[0].endsAfter, 1);
  assert.equal(first.body.endsAfter, 1);
  assert.equal(endLabel(first.bills[0], TODAY), "1 left");
  // Past its due week the paid bill rolls on with the count kept.
  const rolled = projectBills(first.bills, Date.parse("2026-12-02T12:00:00-05:00"));
  assert.equal(rolled.bills[0].dueDate, "2026-12-20");
  assert.equal(rolled.bills[0].paid, false);
  const last = setBillPaid(rolled.bills, first.rows, ACCOUNTS, "bill-a", true, Date.parse("2026-12-20T12:00:00-05:00"));
  assert.equal(last.bills[0].endsAfter, 0);
  assert.equal(billDone(last.bills[0], "2026-12-20"), true);
  assert.equal(endLabel(last.bills[0], "2026-12-20"), "Done");
  assert.equal(nextAutopay(last.bills[0], "2026-12-20"), null);
  // A Done bill does not roll away, even long after.
  const far = projectBills(last.bills, Date.parse("2027-03-01T12:00:00-05:00"));
  assert.equal(far.bills[0].dueDate, "2026-12-20");
  assert.equal(far.bills[0].endsAfter, 0);
  const view = billsView(far.bills, "2027-03-01");
  assert.deepEqual(view.sections.map((section) => section.name), ["Done"], "it stays visible");
  assert.equal(view.count, 0);
  assert.equal(view.monthlyCents, 0);
  assert.match(billLine(far.bills[0], null, "2027-03-01", ""), /^Done · Monthly/);
  // Undo gives the payment back.
  const undone = setBillPaid(last.bills, last.rows, ACCOUNTS, "bill-a", false, Date.parse("2026-12-20T13:00:00-05:00"));
  assert.equal(undone.bills[0].endsAfter, 1);
  assert.equal(undone.bills[0].paid, false);
});

test("endsOn stops projection, the next autopay and the monthly cost", () => {
  const ending = bill({ endsOn: "2026-12-20", dueDate: "2026-11-20" });
  assert.equal(nextAutopay(ending, "2026-12-01"), "2026-12-20");
  assert.equal(nextAutopay(ending, "2026-12-21"), null);
  assert.equal(billDone(ending, "2026-12-21"), true);
  assert.equal(endLabel(ending, "2026-12-01"), "Ends Dec 20");
  assert.equal(endLabel(ending, "2026-12-21"), "Done");
  const live = bill({ id: "bill-b", amountCents: 6000 });
  assert.equal(monthlyCents([ending, live], "2026-12-01"), 16_000);
  assert.equal(monthlyCents([ending, live], "2026-12-21"), 6000, "an ended bill leaves the monthly cost");
  assert.equal(billsView([ending, live], "2026-12-21").count, 1);
});

test("the forecast stops at the end date and after the remaining payments", () => {
  const cash = [ACCOUNTS[0]];
  const byDate = forecastCashflow(cash, [bill({ endsOn: "2026-12-20" })], NOW);
  assert.deepEqual(byDate.events.filter((item) => item.billId === "bill-a").map((item) => item.date), ["2026-11-20", "2026-12-20"]);
  const noEnd = forecastCashflow(cash, [bill()], NOW);
  assert.equal(noEnd.events.filter((item) => item.billId === "bill-a").length, 2, "30 days reaches two monthly charges");
  const byCount = forecastCashflow(cash, [bill({ endsAfter: 1, recurrence: "weekly" })], NOW);
  assert.equal(byCount.events.filter((item) => item.billId === "bill-a").length, 1);
  const paidThisWeek = forecastCashflow(cash, [bill({ endsAfter: 1, recurrence: "weekly", paid: true })], NOW);
  assert.deepEqual(paidThisWeek.events.filter((item) => item.billId === "bill-a").map((item) => item.date), ["2026-11-27"], "the paid period is not charged again");
  const done = forecastCashflow(cash, [bill({ endsAfter: 0, paid: true })], NOW);
  assert.equal(done.events.length, 0);
  const biweekly = forecastCashflow(cash, [bill({ recurrence: "biweekly" })], NOW);
  assert.deepEqual(biweekly.events.map((item) => item.date), ["2026-11-20", "2026-12-04", "2026-12-18"]);
});

test("an Owed item paid by a live installment is not subtracted again", () => {
  const list = [ACCOUNTS[0], ACCOUNTS[1]];
  const linked = forecastCashflow(list, [bill({ owedId: "acct-owed", endsAfter: 3 })], NOW);
  assert.equal(linked.events.some((item) => item.kind === "owed"), false);
  assert.equal(linked.events.filter((item) => item.kind === "bill").length, 2);
  assert.deepEqual(linked.unknowns.filter((item) => item.owedId === "acct-owed").map((item) => item.detail), ["Paid by installments"]);
  const unlinked = forecastCashflow(list, [bill({ endsAfter: 3 })], NOW);
  assert.equal(unlinked.events.some((item) => item.kind === "owed"), true, "without a link it counts as before");
  const finished = forecastCashflow(list, [bill({ owedId: "acct-owed", endsAfter: 0, paid: true })], NOW);
  assert.equal(finished.events.some((item) => item.kind === "owed"), true, "a finished installment no longer pays it");
});

test("validation: ends, count, date, link and clearing", () => {
  const make = (body) => createBill([], ACCOUNTS, { name: "Plan", amountCents: 5000, dueDate: "2026-11-20", recurrence: "monthly", accountId: "acct-checking", ...body }, NOW);
  assert.equal(make({ endsAfter: 3 }).status, 201);
  assert.equal(make({ endsAfter: 0 }).body.field, "endsAfter");
  assert.equal(make({ endsAfter: 2.5 }).body.field, "endsAfter");
  assert.equal(make({ endsAfter: 1000 }).body.field, "endsAfter");
  assert.equal(make({ endsOn: "2026-13-45" }).body.field, "endsOn");
  assert.equal(make({ endsOn: "2026-11-01" }).body.field, "endsOn", "before the due date");
  assert.equal(make({ endsAfter: 3, endsOn: "2026-12-20" }).status, 400, "only one end");
  assert.equal(make({ owedId: "acct-checking" }).body.field, "owedId", "must be an Owed item");
  assert.equal(make({ owedId: "acct-gone" }).body.field, "owedId");
  const ok = make({ endsOn: "2027-03-01", owedId: "acct-owed" });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.owedName, "Furniture plan (example)");
  assert.equal(make({ recurrence: "daily" }).body.field, "recurrence");

  const stored = [bill({ endsAfter: 4, owedId: "acct-owed" })];
  // An edit that doesn't touch the end or the link keeps both, and does not fail on them.
  const renamed = patchBill(stored, [], ACCOUNTS, "bill-a", { name: "Renamed" }, NOW);
  assert.equal(renamed.status, 200);
  assert.equal(renamed.bills[0].endsAfter, 4);
  assert.equal(renamed.bills[0].owedId, "acct-owed");
  // The linked debt went missing from the account list: an unrelated edit still saves, a new link does not.
  assert.equal(patchBill(stored, [], [ACCOUNTS[0]], "bill-a", { amountCents: 9000 }, NOW).status, 200);
  assert.equal(patchBill(stored, [], [ACCOUNTS[0]], "bill-a", { owedId: "acct-other" }, NOW).status, 400);
  // Switching to a date end needs the count cleared in the same edit.
  assert.equal(patchBill(stored, [], ACCOUNTS, "bill-a", { endsOn: "2027-01-01" }, NOW).status, 400);
  const switched = patchBill(stored, [], ACCOUNTS, "bill-a", { endsAfter: null, endsOn: "2027-01-01" }, NOW);
  assert.equal(switched.status, 200);
  assert.equal("endsAfter" in switched.bills[0], false);
  assert.equal(switched.bills[0].endsOn, "2027-01-01");
  const cleared = patchBill(stored, [], ACCOUNTS, "bill-a", { endsAfter: null, owedId: null }, NOW);
  assert.equal("endsAfter" in cleared.bills[0] || "owedId" in cleared.bills[0], false);
});

test("marking paid lowers the linked Owed balance, floors at 0, and undo restores it", () => {
  const bills = [bill({ owedId: "acct-owed", endsAfter: 3 })];
  const paid = setBillPaid(bills, [], ACCOUNTS, "bill-a", true, NOW);
  assert.equal(paid.accounts.find((item) => item.id === "acct-owed").balanceCents, 15_000);
  assert.equal(ACCOUNTS[1].balanceCents, 25_000, "the input is not changed");
  const back = setBillPaid(paid.bills, paid.rows, paid.accounts, "bill-a", false, NOW);
  assert.equal(back.accounts.find((item) => item.id === "acct-owed").balanceCents, 25_000);
  assert.equal(back.bills[0].endsAfter, 3);
  assert.equal("owedApplied" in back.bills[0], false);

  const small = ACCOUNTS.map((item) => (item.id === "acct-owed" ? { ...item, balanceCents: 4000 } : item));
  const floored = setBillPaid(bills, [], small, "bill-a", true, NOW);
  assert.equal(floored.accounts.find((item) => item.id === "acct-owed").balanceCents, 0);
  const restored = setBillPaid(floored.bills, floored.rows, floored.accounts, "bill-a", false, NOW);
  assert.equal(restored.accounts.find((item) => item.id === "acct-owed").balanceCents, 4000, "only what was taken comes back");
  // Marking an already paid bill paid again changes nothing.
  const twice = setBillPaid(paid.bills, paid.rows, paid.accounts, "bill-a", true, NOW);
  assert.equal(twice.accounts, undefined);
  // A bill with no link leaves accounts alone.
  assert.equal(setBillPaid([bill()], [], ACCOUNTS, "bill-a", true, NOW).accounts, undefined);
});

test("deleting an Owed account clears the links", () => {
  const bills = [bill({ owedId: "acct-owed", owedApplied: 100, endsAfter: 2 }), bill({ id: "bill-b" })];
  const next = unlinkOwed(bills, "acct-owed");
  assert.equal("owedId" in next[0], false);
  assert.equal("owedApplied" in next[0], false);
  assert.equal(next[0].endsAfter, 2, "the end stays");
  assert.equal(next[1], bills[1]);
  assert.equal(unlinkOwed(bills, "acct-none"), bills);
});

// The same round trip on every store: create an installment linked to an Owed debt, pay, undo, floor, delete the debt.
async function journey(store, label) {
  const owed = await store.financeCreateAccount({ name: "Couch plan (example)", type: "owed", balanceCents: 25_000, dueDate: "2026-11-27" }, NOW, `owed-${label}`);
  assert.equal(owed.status, 201, label);
  const created = await store.financeCreateBill(
    { name: "Couch installment (example)", amountCents: 10_000, dueDate: "2026-11-21", recurrence: "biweekly", accountId: "acct-checking", endsAfter: 3, owedId: owed.body.id },
    NOW,
    `bill-${label}`,
  );
  assert.equal(created.status, 201, `${label}: ${JSON.stringify(created.body)}`);
  assert.equal(created.body.owedName, "Couch plan (example)");
  const id = created.body.id;
  const balance = async () => (await store.financeAccounts(NOW)).accounts.find((item) => item.id === owed.body.id).balanceCents;
  const find = async () => (await store.financeBills(NOW)).bills.find((item) => item.id === id);

  assert.equal((await store.financeBills(NOW)).owed.some((item) => item.id === owed.body.id), true, `${label}: the picker lists it`);
  const forecast = forecastCashflow((await store.financeAccounts(NOW)).accounts, (await store.financeBills(NOW)).bills, NOW);
  assert.equal(forecast.events.some((item) => item.kind === "owed"), false, `${label}: no double count`);

  assert.equal((await store.financePatchBill(id, { paid: true }, NOW)).status, 200, label);
  assert.equal(await balance(), 15_000, `${label}: paid lowers it`);
  const paid = await find();
  assert.equal(paid.endsAfter, 2, `${label}: counts down`);
  assert.equal(paid.paid, true);
  assert.equal((await store.financePatchBill(id, { paid: true }, NOW)).status, 200);
  assert.equal(await balance(), 15_000, `${label}: paying twice takes nothing more`);
  assert.equal((await store.financePatchBill(id, { paid: false }, NOW)).status, 200, label);
  assert.equal(await balance(), 25_000, `${label}: undo restores it`);
  assert.equal((await find()).endsAfter, 3);

  // An edit that clears the end and keeps the link, then pay past the balance.
  assert.equal((await store.financePatchBill(id, { amountCents: 40_000 }, NOW)).status, 200, label);
  assert.equal((await find()).endsAfter, 3, `${label}: an untouched end survives an edit`);
  assert.equal((await store.financePatchBill(id, { paid: true }, NOW)).status, 200);
  assert.equal(await balance(), 0, `${label}: floored at 0`);
  assert.equal((await store.financePatchBill(id, { paid: false }, NOW)).status, 200);
  assert.equal(await balance(), 25_000, `${label}: only what was taken comes back`);

  assert.equal((await store.financeDeleteAccount(owed.body.id)).status, 200, label);
  const after = await find();
  assert.equal(after.owedId, null, `${label}: the link is dropped`);
  assert.equal(after.endsAfter, 3, `${label}: the end stays`);
  assert.equal((await store.financePatchBill(id, { paid: true }, NOW)).status, 200);
  assert.equal((await find()).endsAfter, 2, `${label}: still pays without the link`);
}

test("memory store: installment pay, undo and delete round trip", async () => {
  await journey(installMemoryFinance({}), "memory");
});

test("upstash store: installment pay, undo and delete round trip", async () => {
  const fake = await startFakeUpstash();
  try {
    await journey(createUpstashStore({ url: fake.url, token: fake.token, env: SEEDED }), "upstash");
  } finally {
    fake.stop();
  }
});

test("libsql store: installment pay, undo and delete round trip", async () => {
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
