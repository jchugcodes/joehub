import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@libsql/client";
import { SEED_BILLS, createBill, patchBill, setBillPaid } from "../lib/bills.mjs";
import { planLabel } from "../lib/bills-view.mjs";
import { SEED_ACCOUNTS, installMemoryFinance } from "../lib/finance.mjs";
import { createRuntime } from "../lib/store.mjs";
import { createUpstashStore } from "../lib/store-upstash.mjs";
import { migrateLibsql } from "../scripts/libsql-migrate.mjs";
import { startFakeUpstash } from "./support/fakes.mjs";

// BC: renewal and cancellation intentions on a bill. Tracking only. Every bill here is fictional.
const NOW = Date.parse("2026-11-11T11:42:00.000Z");
const SEEDED = { NODE_ENV: "production" };
const BASE = { name: "Gym (example)", amountCents: 3000, dueDate: "2026-12-01", recurrence: "monthly", accountId: "acct-checking", category: "fun" };

function made() {
  const created = createBill([], SEED_ACCOUNTS, BASE, NOW, 1);
  assert.equal(created.status, 201);
  return created;
}

test("a bill starts with no plan and a plan saves, changes and clears", () => {
  const { body, bills } = made();
  assert.equal(body.plan, null);
  assert.equal(body.planBy, null);
  assert.equal(body.planNote, "");
  const set = patchBill(bills, [], SEED_ACCOUNTS, body.id, { plan: "cancel", planBy: "2027-01-05", planNote: "  Too pricey  " }, NOW);
  assert.equal(set.status, 200);
  assert.deepEqual([set.body.plan, set.body.planBy, set.body.planNote], ["cancel", "2027-01-05", "Too pricey"]);
  // An edit that leaves the plan fields out keeps them.
  const renamed = patchBill(set.bills, [], SEED_ACCOUNTS, body.id, { name: "Gym club (example)" }, NOW);
  assert.deepEqual([renamed.body.plan, renamed.body.planBy, renamed.body.planNote], ["cancel", "2027-01-05", "Too pricey"]);
  // Marking paid keeps them too.
  const paid = setBillPaid(renamed.bills, [], SEED_ACCOUNTS, body.id, true, NOW);
  assert.equal(paid.body.plan, "cancel");
  // Switch to renew with no date.
  const renew = patchBill(set.bills, [], SEED_ACCOUNTS, body.id, { plan: "renew", planBy: null, planNote: null }, NOW);
  assert.deepEqual([renew.body.plan, renew.body.planBy, renew.body.planNote], ["renew", null, ""]);
  // Clearing returns the stored bill to exactly what it was.
  const cleared = patchBill(set.bills, [], SEED_ACCOUNTS, body.id, { plan: null, planBy: null, planNote: null }, NOW);
  assert.equal(cleared.status, 200);
  const stored = cleared.bills[0];
  assert.equal("plan" in stored || "planBy" in stored || "planNote" in stored, false);
  const { updatedAt: _u, ...after } = stored;
  const { updatedAt: _v, ...before } = bills[0];
  assert.deepEqual(after, before);
});

test("the server checks the plan, the date and the 140-character note", () => {
  const { body, bills } = made();
  const patch = (fields) => patchBill(bills, [], SEED_ACCOUNTS, body.id, fields, NOW);
  assert.equal(patch({ plan: "pause" }).status, 400);
  assert.equal(patch({ plan: "pause" }).body.field, "plan");
  assert.equal(patch({ plan: "cancel", planBy: "01/05/2027" }).body.field, "planBy");
  assert.equal(patch({ plan: "cancel", planBy: "2027-02-30" }).status, 400);
  assert.equal(patch({ plan: "cancel", planNote: "x".repeat(141) }).body.field, "planNote");
  assert.equal(patch({ plan: "cancel", planNote: 12 }).status, 400);
  assert.equal(patch({ plan: "cancel", planNote: "x".repeat(140) }).status, 200);
  // A date or note with no plan is refused rather than silently kept.
  assert.equal(patch({ planBy: "2027-01-05" }).body.field, "plan");
  assert.equal(patch({ plan: null, planNote: "orphan" }).status, 400);
  // Create takes a plan too, and checks it the same way.
  assert.equal(createBill([], SEED_ACCOUNTS, { ...BASE, plan: "renew", planBy: "2026-12-20" }, NOW, 1).body.plan, "renew");
  assert.equal(createBill([], SEED_ACCOUNTS, { ...BASE, plan: "nope" }, NOW, 1).status, 400);
});

test("a plan changes no amount, schedule, autopay or other bill field", () => {
  const { body, bills } = made();
  const set = patchBill(bills, [], SEED_ACCOUNTS, body.id, { plan: "cancel", planBy: "2026-11-01" }, NOW);
  const { plan: _p, planBy: _b, updatedAt: _u, ...rest } = set.bills[0];
  const { updatedAt: _v, ...before } = bills[0];
  assert.deepEqual(rest, before);
  assert.equal(set.body.amountCents, 3000);
  assert.equal(set.body.dueDate, "2026-12-01");
  assert.equal(set.body.paid, false);
  assert.equal(SEED_BILLS.some((bill) => "plan" in bill), false);
});

test("the row label: Cancel by a date, Renew, and overdue only while the bill is live", () => {
  const today = "2026-11-20";
  assert.equal(planLabel({ dueDate: "2026-12-01", recurrence: "monthly" }, today), null);
  assert.deepEqual(planLabel({ dueDate: "2026-12-01", recurrence: "monthly", plan: "cancel", planBy: "2027-01-05" }, today), { text: "Cancel by Jan 5, 2027", overdue: false });
  assert.deepEqual(planLabel({ dueDate: "2026-12-01", recurrence: "monthly", plan: "cancel", planBy: "2026-12-05" }, today), { text: "Cancel by Dec 5", overdue: false });
  assert.deepEqual(planLabel({ dueDate: "2026-12-01", recurrence: "monthly", plan: "renew" }, today), { text: "Renew", overdue: false });
  assert.deepEqual(planLabel({ dueDate: "2026-12-01", recurrence: "monthly", plan: "cancel", planBy: "2026-11-20" }, today), { text: "Cancel by Nov 20", overdue: false });
  assert.deepEqual(planLabel({ dueDate: "2026-12-01", recurrence: "monthly", plan: "cancel", planBy: "2026-11-19" }, today), { text: "Cancel overdue", overdue: true });
  assert.deepEqual(planLabel({ dueDate: "2026-12-01", recurrence: "monthly", plan: "renew", planBy: "2026-11-19" }, today), { text: "Renew overdue", overdue: true });
  // An installment with no payments left is finished, so its past date is not overdue.
  assert.equal(planLabel({ dueDate: "2026-12-01", recurrence: "monthly", endsAfter: 0, plan: "cancel", planBy: "2026-11-19" }, today).overdue, false);
});

async function exercise(store, accountId) {
  const body = { ...BASE, accountId };
  const created = await store.financeCreateBill(body, NOW, `plan-${accountId}`);
  assert.equal(created.status, 201);
  const id = created.body.id;
  const bad = await store.financePatchBill(id, { plan: "cancel", planNote: "x".repeat(141) }, NOW);
  assert.equal(bad.status, 400);
  const set = await store.financePatchBill(id, { plan: "cancel", planBy: "2027-01-05", planNote: "Switch to the yearly deal" }, NOW);
  assert.equal(set.status, 200);
  const read = (await store.financeBills(NOW)).bills.find((bill) => bill.id === id);
  assert.deepEqual([read.plan, read.planBy, read.planNote], ["cancel", "2027-01-05", "Switch to the yearly deal"]);
  assert.equal(read.amountCents, 3000);
  const cleared = await store.financePatchBill(id, { plan: null, planBy: null, planNote: null }, NOW);
  assert.equal(cleared.status, 200);
  const after = (await store.financeBills(NOW)).bills.find((bill) => bill.id === id);
  assert.deepEqual([after.plan, after.planBy, after.planNote], [null, null, ""]);
  return after;
}

test("a plan saves, reads and clears in the memory store", async () => {
  const memory = installMemoryFinance({});
  const accountId = SEED_ACCOUNTS.find((account) => !account.closed && account.type !== "credit card" && !account.hiddenFromNetWorth).id;
  await exercise(memory, accountId);
});

test("a plan saves, reads and clears in the Upstash and libSQL stores alike", async () => {
  const fake = await startFakeUpstash();
  const client = createClient({ url: ":memory:" });
  await migrateLibsql({ client, url: ":memory:", test: true });
  try {
    const upstash = createUpstashStore({ url: fake.url, token: fake.token, env: SEEDED });
    const sqlite = createRuntime(
      { ...SEEDED, UPSTASH_REDIS_REST_URL: fake.url, UPSTASH_REDIS_REST_TOKEN: fake.token, JOEHUB_BACKEND_FINANCE: "sqlite", JOEHUB_LIBSQL_URL: "libsql://example.turso.io" },
      { financeClient: client },
    ).store;
    await upstash.financeOverview(NOW);
    await sqlite.financeOverview(NOW);
    const left = await exercise(upstash, "acct-cash");
    const right = await exercise(sqlite, "acct-cash");
    assert.deepEqual(right, left);
    // The plan is stored on the bill document itself, so it survives a reload of the row.
    await upstash.financePatchBill(left.id, { plan: "renew", planBy: "2027-02-01" }, NOW);
    await sqlite.financePatchBill(right.id, { plan: "renew", planBy: "2027-02-01" }, NOW);
    const stored = JSON.parse((await client.execute("SELECT body FROM finance_docs WHERE entity = 'bill' AND web_id = '" + right.id + "'")).rows[0].body);
    assert.deepEqual([stored.plan, stored.planBy], ["renew", "2027-02-01"]);
    assert.equal((await upstash.financeBills(NOW)).bills.find((bill) => bill.id === left.id).plan, "renew");
  } finally {
    client.close();
    fake.stop();
  }
});
