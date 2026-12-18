import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@libsql/client";
import { SEED_CATEGORIES, applyPlanSave, installMemoryFinance } from "../lib/finance.mjs";
import { handleFinancePlan, handleFinanceSavePlan } from "../lib/api.mjs";
import { createStore, login } from "../lib/sessions.mjs";
import { createRuntime } from "../lib/store.mjs";
import { createUpstashStore } from "../lib/store-upstash.mjs";
import { migrateLibsql } from "../scripts/libsql-migrate.mjs";
import { startFakeUpstash } from "./support/fakes.mjs";
import {
  draftBudgets,
  draftCents,
  fillPct,
  flexibleSpend,
  leftToSpend,
  monthBills,
  monthIncome,
  monthOf,
  occurrencesIn,
  planSnapshot,
  planTotals,
  threeMonthAverages,
  weekCaps,
} from "../lib/plan.mjs";

// Every name and amount here is fictional.
const NOV_20 = Date.parse("2026-11-20T12:00:00-05:00");
const CATS = SEED_CATEGORIES.map((category) => ({ ...category }));
const BUDGET_SLUGS = ["dining-out", "groceries", "transport", "subscriptions", "shopping", "utilities", "health-fitness", "fun", "school", "other"];

function spend(id, date, category, cents, extra = {}) {
  return { id, payee: `Sample ${id}`, date, category, type: "expense", amountCents: -cents, ...extra };
}

test("left to spend is the flexible budget less what was spent; open is income less everything planned", () => {
  const split = leftToSpend({ incomeCents: 376_000, billsCents: 177_400, goalsCents: 52_500, flexCents: 132_000, spentCents: 77_800 });
  assert.equal(split.leftCents, 54_200);
  assert.equal(split.openCents, 14_100);
  assert.equal(split.over, false);
  assert.deepEqual(split.parts.map((part) => [part.name, part.cents]), [["Bills", 177_400], ["Goals", 52_500], ["Spent", 77_800], ["Left", 54_200], ["Open", 14_100]]);
  // The bar parts add back up to income when nothing is over.
  assert.equal(split.parts.reduce((sum, part) => sum + part.cents, 0), 376_000);
  const over = leftToSpend({ incomeCents: 100_000, billsCents: 50_000, goalsCents: 0, flexCents: 30_000, spentCents: 41_000 });
  assert.equal(over.leftCents, -11_000);
  assert.equal(over.over, true);
  assert.equal(over.parts.find((part) => part.name === "Left").cents, 0);
});

test("a plan over income holds Save and says by how much; with no income it can't be judged", () => {
  const fits = planTotals({ incomeCents: 300_000, billsCents: 150_000, goals: { a: 50_000 }, budgets: { x: 60_000, y: 40_000 } });
  assert.equal(fits.openCents, 0);
  assert.equal(fits.over, false);
  const over = planTotals({ incomeCents: 300_000, billsCents: 150_000, goals: { a: 50_000 }, budgets: { x: 60_000, y: 40_001 } });
  assert.equal(over.over, true);
  assert.equal(over.overCents, 1);
  assert.equal(over.flexCents, 100_001);
  const none = planTotals({ incomeCents: 0, billsCents: 150_000, goals: {}, budgets: { x: 10_000 } });
  assert.equal(none.judged, false);
  assert.equal(none.over, false);
  assert.equal(none.plannedCents, 160_000);
  // Negative or broken values never count.
  assert.equal(planTotals({ incomeCents: 1000, budgets: { x: -500, y: 1.5 } }).flexCents, 0);
});

test("three-month averages: whole months before this one, months with no data skipped, a partial first month weighted", () => {
  const txns = [
    // History starts Sep 16: September is half covered (15 of 30 days).
    spend("a", "2026-09-16", "groceries", 15_000),
    spend("b", "2026-10-05", "groceries", 30_000),
    spend("c", "2026-11-02", "groceries", 30_000),
    // This month (December) never counts.
    spend("d", "2026-12-01", "groceries", 99_900),
    // Bill payments are under Bills, and excluded rows count for nothing.
    spend("e", "2026-10-07", "groceries", 50_000, { billId: "bill-x" }),
    spend("f", "2026-10-08", "groceries", 50_000, { excluded: true }),
    spend("g", "2026-10-09", "dining-out", 1_001),
  ];
  const { covered, averages } = threeMonthAverages(txns, "2026-12-18", CATS);
  assert.equal(covered, 2.5);
  assert.equal(averages.groceries, 30_000);
  // 1,001 / 2.5 = 400.4 rounds to whole cents.
  assert.equal(averages["dining-out"], 400);
  assert.equal(averages.fun, 0);

  // History that starts this month has no average yet.
  const fresh = threeMonthAverages([spend("h", "2026-12-02", "groceries", 5_000)], "2026-12-18", CATS);
  assert.equal(fresh.covered, 0);
  assert.equal(fresh.averages.groceries, null);
  assert.equal(threeMonthAverages([], "2026-12-18", CATS).averages.groceries, null);

  // A full window divides by three.
  const full = threeMonthAverages([spend("i", "2026-08-01", "other", 0), spend("j", "2026-09-10", "fun", 10_000)], "2026-12-18", CATS);
  assert.equal(full.covered, 3);
  assert.equal(full.averages.fun, 3_333);
});

test("the first plan drafts each bucket from its average, to the nearest whole dollar", () => {
  assert.equal(draftCents(42_649), 42_600);
  assert.equal(draftCents(42_650), 42_700);
  assert.equal(draftCents(49), 0);
  assert.equal(draftCents(null), 0);
  assert.deepEqual(draftBudgets([{ slug: "a", avgCents: 12_345 }, { slug: "b", avgCents: null }]), { a: 12_300, b: 0 });
});

test("week caps: capped buckets only, spent Monday to today, left and over", () => {
  const caps = weekCaps([
    { slug: "a", weekCapCents: 11_000, weekSpentCents: 4_000 },
    { slug: "b", weekCapCents: 6_000, weekSpentCents: 7_500 },
    { slug: "c", weekCapCents: null, weekSpentCents: 9_999 },
    { slug: "d", weekCapCents: 0, weekSpentCents: 100 },
  ]);
  assert.deepEqual(caps, { count: 2, capCents: 17_000, spentCents: 11_500, leftCents: 5_500, over: false });
  assert.equal(weekCaps([{ slug: "a", weekCapCents: 1_000, weekSpentCents: 1_001 }]).over, true);
  assert.equal(fillPct(7_500, 6_000), 100);
  assert.equal(fillPct(1_500, 6_000), 25);
  assert.equal(fillPct(500, 0), 100);
});

test("Detroit days: just after midnight UTC on Dec 1 is still November in Detroit", () => {
  const late = Date.parse("2026-12-01T03:30:00Z");
  const snap = planSnapshot({ transactions: [spend("a", "2026-11-30", "groceries", 2_500)], categories: CATS, saved: true, now: late });
  assert.equal(snap.today, "2026-11-30");
  assert.equal(snap.month.start, "2026-11-01");
  assert.equal(snap.month.daysLeft, 1);
  assert.equal(snap.buckets.find((bucket) => bucket.slug === "groceries").spentCents, 2_500);
  assert.deepEqual(monthOf("2028-02-10"), { start: "2028-02-01", end: "2028-02-29", days: 29, day: 10, daysLeft: 20, label: "Feb" });
});

test("repeating dates land on both sides of the anchor and clamp to short months", () => {
  assert.deepEqual(occurrencesIn("2026-12-18", "biweekly", "2026-12-01", "2026-12-31"), ["2026-12-04", "2026-12-18"]);
  assert.deepEqual(occurrencesIn("2026-10-31", "monthly", "2027-02-01", "2027-02-28"), ["2027-02-28"]);
  assert.deepEqual(occurrencesIn("2026-03-15", "yearly", "2026-12-01", "2026-12-31"), []);
  assert.deepEqual(occurrencesIn("2025-12-15", "yearly", "2026-12-01", "2026-12-31"), ["2026-12-15"]);
  assert.equal(occurrencesIn("2026-12-01", "weekly", "2026-12-01", "2026-12-31").length, 5);
  // A payday stored as the next one still finds the earlier one this month.
  assert.deepEqual(monthIncome([{ amountCents: 150_000, nextDate: "2026-12-18", recurrence: "biweekly" }, { amountCents: 0, nextDate: "2026-12-01", recurrence: "monthly" }], "2026-12-10"), { cents: 300_000, count: 2 });
});

test("bills: a charge before today has autopaid, a marked bill is paid, and only this month's due date can be tapped", () => {
  const view = monthBills(
    [
      { id: "b1", name: "Sample rent", amountCents: 100_000, dueDate: "2026-11-01", recurrence: "monthly" },
      { id: "b2", name: "Sample phone", amountCents: 5_000, dueDate: "2026-12-22", recurrence: "monthly" },
      { id: "b3", name: "Sample gym", amountCents: 3_000, dueDate: "2026-12-24", recurrence: "monthly", paid: true },
      { id: "b4", name: "Sample lawn", amountCents: 1_000, dueDate: "2026-12-04", recurrence: "weekly" },
      { id: "b5", name: "Sample ended", amountCents: 9_000, dueDate: "2026-12-20", recurrence: "monthly", endsAfter: 0 },
    ],
    "2026-12-18",
  );
  const by = Object.fromEntries(view.rows.map((row) => [row.id, row]));
  assert.deepEqual([by.b1.paid, by.b1.toggle, by.b1.date], [true, null, "2026-12-01"]);
  assert.deepEqual([by.b2.paid, by.b2.toggle], [false, "paid"]);
  assert.deepEqual([by.b3.paid, by.b3.toggle], [true, "undo"]);
  // The stored due date is the next unpaid charge: unmarked and behind today, it is overdue.
  assert.deepEqual([by.b4.count, by.b4.totalCents, by.b4.paid, by.b4.overdue, by.b4.date], [4, 4_000, false, true, "2026-12-04"]);
  assert.equal(by.b5, undefined);
  assert.equal(view.totalCents, 100_000 + 5_000 + 3_000 + 4_000);
  assert.equal(view.paidCount, 2);
  // Unpaid rows first.
  assert.equal(view.rows[0].paid, false);
});

test("bills: a weekly bill follows its due-date charge, undo only while that date is ahead, and an unmarked past due date is overdue", () => {
  const view = monthBills(
    [
      { id: "w1", name: "Sample weekly", amountCents: 1_500, dueDate: "2026-12-23", recurrence: "weekly", paid: true },
      { id: "m1", name: "Sample paid monthly", amountCents: 4_000, dueDate: "2026-12-16", recurrence: "monthly", paid: true },
      { id: "m2", name: "Sample late monthly", amountCents: 6_000, dueDate: "2026-12-16", recurrence: "monthly" },
    ],
    "2026-12-18",
  );
  const by = Object.fromEntries(view.rows.map((row) => [row.id, row]));
  // Charges Dec 2, 9, 16, 23, 30. The row is the Dec 23 charge, which is marked paid, so the tap takes it back.
  assert.deepEqual([by.w1.count, by.w1.totalCents, by.w1.paid, by.w1.overdue, by.w1.toggle], [5, 7_500, true, false, "undo"]);
  // Paid and already past: the date settles it, so there is nothing to undo.
  assert.deepEqual([by.m1.paid, by.m1.overdue, by.m1.toggle], [true, false, null]);
  // Unmarked and past: overdue, not paid, and no tap.
  assert.deepEqual([by.m2.paid, by.m2.overdue, by.m2.date, by.m2.toggle], [false, true, "2026-12-16", null]);
  assert.equal(view.paidCount, 2);
});

test("bills: no charge before the bill was added, and an installment stops after its last payment", () => {
  const added = Date.parse("2026-12-10T15:00:00Z");
  const view = monthBills(
    [
      { id: "n1", name: "Sample new monthly", amountCents: 2_000, dueDate: "2027-01-05", recurrence: "monthly", createdAt: added },
      { id: "i1", name: "Sample installment", amountCents: 2_500, dueDate: "2026-12-02", recurrence: "weekly", endsAfter: 1 },
      { id: "w2", name: "Sample new weekly", amountCents: 1_000, dueDate: "2026-12-21", recurrence: "weekly", createdAt: new Date(added).toISOString() },
      { id: "o1", name: "Sample old monthly", amountCents: 3_000, dueDate: "2027-01-05", recurrence: "monthly" },
    ],
    "2026-12-18",
  );
  const by = Object.fromEntries(view.rows.map((row) => [row.id, row]));
  // First due in January and added after Dec 5: nothing in December.
  assert.equal(by.n1, undefined);
  assert.deepEqual([by.i1.count, by.i1.totalCents], [1, 2_500]);
  // Added Dec 10 (Detroit): the Dec 7 charge never happened; Dec 14, 21 and 28 count.
  assert.deepEqual([by.w2.count, by.w2.totalCents], [3, 3_000]);
  // With no createdAt the earlier charge still counts, as before.
  assert.equal(by.o1.count, 1);
  assert.equal(view.totalCents, 2_500 + 3_000 + 3_000);
});

test("saving the plan refuses unknown fields and buckets by name, never echoing values, and caps budgets", () => {
  const budgets = Object.fromEntries(BUDGET_SLUGS.map((slug) => [slug, 0]));
  const stray = applyPlanSave(CATS, [], { budgets, goals: {}, secret: "sample-value-123" });
  assert.equal(stray.status, 400);
  assert.equal(stray.body.field, "secret");
  assert.ok(!JSON.stringify(stray.body).includes("sample-value-123"));
  const bucket = applyPlanSave(CATS, [], { budgets: { ...budgets, "no-such-bucket": 4_242_424 } });
  assert.equal(bucket.status, 400);
  assert.equal(bucket.body.field, "no-such-bucket");
  assert.ok(!JSON.stringify(bucket.body).includes("4242424"));
  const big = applyPlanSave(CATS, [], { budgets: { ...budgets, groceries: 100_000_000_01 } });
  assert.equal(big.status, 400);
  assert.equal(big.body.field, "groceries");
  assert.equal(applyPlanSave(CATS, [], { budgets: { ...budgets, groceries: 100_000_000_00 } }).status, 200);
  assert.equal(applyPlanSave(CATS, [], { budgets }).status, 200);
});

test("flexible spend leaves out bill payments, excluded rows and hidden buckets; unknown buckets are no bucket", () => {
  const cats = CATS.map((category) => (category.slug === "fun" ? { ...category, hidden: true } : category));
  const out = flexibleSpend(
    [
      spend("a", "2026-12-02", "groceries", 1_000),
      spend("b", "2026-12-02", "fun", 2_000),
      spend("c", "2026-12-02", null, 3_000),
      spend("d", "2026-12-02", "gone-bucket", 4_000),
      spend("e", "2026-12-02", "groceries", 5_000, { source: "bill" }),
      { id: "f", date: "2026-12-03", category: "groceries", type: "refund", amountCents: 400 },
      spend("g", "2026-11-30", "groceries", 9_000),
    ],
    "2026-12-01",
    "2026-12-18",
    cats,
  );
  assert.deepEqual(out, { groceries: 600, uncategorized: 7_000 });
});

test("the snapshot: buckets with budgets and caps, goals that are not paused, and the hero's split", () => {
  const snap = planSnapshot({
    transactions: [spend("a", "2026-11-17", "groceries", 4_000), spend("b", "2026-11-03", "dining-out", 2_000)],
    categories: CATS.map((category) => (category.slug === "groceries" ? { ...category, monthlyCapCents: 30_000 } : category)),
    caps: { groceries: 12_000 },
    saved: true,
    bills: [{ id: "b1", name: "Sample rent", amountCents: 100_000, dueDate: "2026-11-01", recurrence: "monthly" }],
    goals: [
      { slug: "g1", name: "Sample fund", savedCents: 50_000, targetCents: 200_000, monthlyCents: 10_000 },
      { slug: "g2", name: "Sample paused", savedCents: 0, targetCents: 1_000, monthlyCents: 5_000, status: "paused" },
    ],
    income: [{ amountCents: 200_000, nextDate: "2026-11-06", recurrence: "biweekly" }],
    now: NOV_20,
  });
  const groceries = snap.buckets.find((bucket) => bucket.slug === "groceries");
  assert.deepEqual([groceries.budgetCents, groceries.spentCents, groceries.weekCapCents, groceries.weekSpentCents, groceries.color], [30_000, 4_000, 12_000, 4_000, "var(--data-blue)"]);
  assert.equal(snap.incomeCents, 400_000);
  assert.equal(snap.billsCents, 100_000);
  assert.deepEqual(snap.goals.map((goal) => [goal.slug, goal.monthlyCents, goal.pct]), [["g1", 10_000, 25]]);
  assert.equal(snap.goalsCents, 10_000);
  assert.equal(snap.spentCents, 6_000);
  assert.equal(snap.leftCents, snap.flexCents - 6_000);
  assert.equal(snap.openCents, 400_000 - 100_000 - 10_000 - snap.flexCents);
  assert.equal(snap.week.start, "2026-11-16");
  // Not saved yet: nothing is planned, so the screen offers the first plan.
  const draft = planSnapshot({ transactions: [], categories: CATS, saved: false, now: NOV_20 });
  assert.equal(draft.saved, false);
  assert.equal(draft.flexCents, 0);
});

test("saving the plan sets budgets and goal amounts together; a bad value changes nothing", async () => {
  const store = installMemoryFinance(createStore());
  const goals = await store.financeGoals();
  const budgets = Object.fromEntries(BUDGET_SLUGS.map((slug) => [slug, slug === "groceries" ? 41_100 : 0]));
  const bad = await store.financeSavePlan({ budgets, goals: { [goals[0].slug]: -1 } }, "plan-bad");
  assert.equal(bad.status, 400);
  assert.equal((await store.financeBundle()).budgetsSaved, false);
  assert.equal((await store.financeGoals())[0].monthlyCents, goals[0].monthlyCents);
  const missing = await store.financeSavePlan({ budgets, goals: { "no-such-goal": 100 } }, "");
  assert.equal(missing.status, 400);
  const short = await store.financeSavePlan({ budgets: { groceries: 100 } }, "");
  assert.equal(short.status, 400);
  const saved = await store.financeSavePlan({ budgets, goals: { [goals[0].slug]: 12_300 } }, "plan-1");
  assert.deepEqual(saved, { status: 200, body: { saved: true } });
  const bundle = await store.financeBundle();
  assert.equal(bundle.budgetsSaved, true);
  assert.equal(bundle.categories.find((category) => category.slug === "groceries").monthlyCapCents, 41_100);
  assert.equal((await store.financeGoals())[0].monthlyCents, 12_300);
  assert.equal(applyPlanSave(CATS, [], { budgets: "nope" }).status, 400);
});

test("the plan reads in one answer and saves through the route", async () => {
  const store = installMemoryFinance(createStore());
  const env = { NODE_ENV: "development", JOEHUB_DEV_AUTH: "1", JOEHUB_SESSION_SECRET: "plan-test-secret-value" };
  const session = login({ username: "synthetic", password: "synthetic", device_label: "plan" }, env, store, NOV_20);
  const headers = new Headers({ cookie: `joehub_session=${session.cookie}` });
  const read = await handleFinancePlan(headers, env, store, null, NOV_20, "127.0.0.1", "https://joehub.test/api/finance/plan");
  assert.equal(read.status, 200);
  assert.equal(read.body.today, "2026-11-20");
  assert.ok(read.body.buckets.length >= 5);
  assert.ok(read.body.bills.rows.length > 0);
  const budgets = Object.fromEntries(read.body.buckets.map((bucket) => [bucket.slug, draftCents(bucket.avgCents)]));
  const request = new Request("https://joehub.test/api/finance/plan", { method: "PATCH", body: JSON.stringify({ budgets }), headers: { "content-type": "application/json" } });
  const saved = await handleFinanceSavePlan(new Headers({ cookie: `joehub_session=${session.cookie}`, "idempotency-key": "plan-route-1" }), env, store, null, NOV_20, "127.0.0.1", request);
  assert.equal(saved.status, 200);
  const again = await handleFinancePlan(headers, env, store, null, NOV_20, "127.0.0.1", "https://joehub.test/api/finance/plan");
  assert.equal(again.body.saved, true);
  const broken = new Request("https://joehub.test/api/finance/plan", { method: "PATCH", body: "{", headers: { "content-type": "application/json" } });
  assert.equal((await handleFinanceSavePlan(headers, env, store, null, NOV_20, "127.0.0.1", broken)).status, 400);
});

test("sqlite and upstash save the plan alike, and a failed save leaves both unchanged", async () => {
  const fake = await startFakeUpstash();
  const client = createClient({ url: ":memory:" });
  await migrateLibsql({ client, url: ":memory:", test: true });
  const SEEDED = { NODE_ENV: "production" };
  try {
    const upstash = createUpstashStore({ url: fake.url, token: fake.token, env: SEEDED });
    const sqlite = createRuntime(
      { ...SEEDED, UPSTASH_REDIS_REST_URL: fake.url, UPSTASH_REDIS_REST_TOKEN: fake.token, JOEHUB_BACKEND_FINANCE: "sqlite", JOEHUB_LIBSQL_URL: "libsql://example.turso.io" },
      { financeClient: client },
    ).store;
    const results = [];
    for (const store of [upstash, sqlite]) {
      await store.financeOverview(NOV_20);
      const goals = await store.financeGoals();
      const budgets = Object.fromEntries(BUDGET_SLUGS.map((slug) => [slug, slug === "fun" ? 7_700 : 0]));
      const bad = await store.financeSavePlan({ budgets, goals: { [goals[1].slug]: "lots" } }, "plan-bad");
      const afterBad = await store.financeBundle();
      const saved = await store.financeSavePlan({ budgets, goals: { [goals[1].slug]: 33_300 } }, "plan-ok");
      const replay = await store.financeSavePlan({ budgets: {} }, "plan-ok");
      const after = await store.financeBundle();
      results.push({
        bad: bad.status,
        savedBefore: afterBad.budgetsSaved,
        goalBefore: afterBad.goals[1].monthlyCents === goals[1].monthlyCents,
        saved: saved.status,
        replay: replay.status,
        fun: after.categories.find((category) => category.slug === "fun").monthlyCapCents,
        goal: after.goals[1].monthlyCents,
        savedAfter: after.budgetsSaved,
      });
    }
    assert.deepEqual(results[1], results[0]);
    assert.deepEqual(results[0], { bad: 400, savedBefore: false, goalBefore: true, saved: 200, replay: 200, fun: 7_700, goal: 33_300, savedAfter: true });
  } finally {
    client.close();
    fake.stop();
  }
});
