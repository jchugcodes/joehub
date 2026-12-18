import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@libsql/client";
import { handleFinanceAccounts, handleFinanceOverview } from "../lib/api.mjs";
import { monthCheck } from "../lib/checkin.mjs";
import { categoriesSnapshot, installMemoryFinance, SEED_TRANSACTIONS } from "../lib/finance.mjs";
import { createLimiter } from "../lib/ratelimit.mjs";
import { createStore, login } from "../lib/sessions.mjs";
import { createSqliteStore } from "../lib/store-sqlite.mjs";
import { migrateLibsql } from "../scripts/libsql-migrate.mjs";
import { accountsVerdict, billsVerdict, goalOnTrack, goalsVerdict, monthsLeft, monthVerdict, screenToday, weekVerdict } from "../lib/verdicts.mjs";

const ENV = { JOEHUB_DEV_AUTH: "1", JOEHUB_SESSION_SECRET: "verdicts-unit-secret-value", NODE_ENV: "development" };

// Weeks run Monday to Sunday: Nov 9–15, 2026.
const WEEK = "2026-11-09";

test("screen today reads asOf the way the API does, as a Detroit day", () => {
  assert.equal(screenToday("2026-11-10T15:00:00-05:00"), "2026-11-10");
  // A bare date parses as UTC midnight, which is still the day before in Detroit, as on the server.
  assert.equal(screenToday("2026-11-10"), "2026-11-09");
  assert.equal(screenToday("", Date.parse("2026-12-18T03:00:00Z")), "2026-12-17");
  assert.equal(screenToday("not a date", Date.parse("2026-12-18T17:00:00Z")), "2026-12-18");
});

test("week: what is left of the caps through Sunday, about so much a day", () => {
  // Tuesday: 6 days left, today included. $390 − $311.93 = $78.07, about $13 a day.
  assert.deepEqual(weekVerdict({ capsCents: 39_000, cappedSpentCents: 31_193, weekStart: WEEK, today: "2026-11-10" }), {
    tone: "plain",
    text: "$78.07 left this week, about $13 a day",
  });
  // Friday: 3 days left. $78 / 3 = $26.
  assert.equal(weekVerdict({ capsCents: 39_000, cappedSpentCents: 31_200, weekStart: WEEK, today: "2026-11-13" }).text, "$78 left this week, about $26 a day");
  // Under $1 a day keeps its cents.
  assert.equal(weekVerdict({ capsCents: 39_000, cappedSpentCents: 38_850, weekStart: WEEK, today: "2026-11-13" }).text, "$1.50 left this week, about $0.50 a day");
});

test("week: the last day of the week says it is all for today", () => {
  assert.equal(weekVerdict({ capsCents: 39_000, cappedSpentCents: 31_200, weekStart: WEEK, today: "2026-11-15" }).text, "$78 left this week, all for today");
});

test("week: over the caps is warn, even by a cent", () => {
  assert.deepEqual(weekVerdict({ capsCents: 39_000, cappedSpentCents: 43_000, weekStart: WEEK, today: "2026-11-12" }), { tone: "warn", text: "$40 over this week's caps" });
  assert.deepEqual(weekVerdict({ capsCents: 39_000, cappedSpentCents: 39_001, weekStart: WEEK, today: "2026-11-12" }), { tone: "warn", text: "$0.01 over this week's caps" });
  assert.deepEqual(weekVerdict({ capsCents: 39_000, cappedSpentCents: 39_000, weekStart: WEEK, today: "2026-11-12" }), { tone: "plain", text: "Right at this week's caps, nothing left" });
});

test("week: a past week gets a past-tense verdict", () => {
  const today = "2026-11-18";
  assert.deepEqual(weekVerdict({ capsCents: 39_000, cappedSpentCents: 37_800, weekStart: WEEK, today }), { tone: "plain", text: "Ended $12 under caps" });
  assert.deepEqual(weekVerdict({ capsCents: 39_000, cappedSpentCents: 40_050, weekStart: WEEK, today }), { tone: "warn", text: "Ended $10.50 over caps" });
  assert.equal(weekVerdict({ capsCents: 39_000, cappedSpentCents: 39_000, weekStart: WEEK, today }).text, "Ended right at caps");
});

test("week: no caps or no dates, no line", () => {
  assert.equal(weekVerdict({ capsCents: 0, cappedSpentCents: 500, weekStart: WEEK, today: "2026-11-10" }), null);
  assert.equal(weekVerdict({ capsCents: 39_000, cappedSpentCents: 500, weekStart: "", today: "2026-11-10" }), null);
  assert.equal(weekVerdict({ capsCents: 39_000, cappedSpentCents: 500, weekStart: WEEK, today: "" }), null);
  assert.equal(weekVerdict(), null);
});

test("month: on pace, ahead of pace, or over, with the same tone as the check-in", () => {
  // Day 10 of 30, a third of $1,500 is $500: $400 spent is on pace. 21 days left, today included: $1,100 / 21 → $52.
  const pace = { spentCents: 40_000, planCents: 150_000, day: 10, days: 30 };
  assert.equal(monthCheck(pace).tone, "pace");
  assert.deepEqual(monthVerdict(pace), { tone: "plain", text: "On pace: $1,100 left, about $52 a day for the rest of the month" });
  const ahead = { spentCents: 90_000, planCents: 150_000, day: 10, days: 30 };
  assert.equal(monthCheck(ahead).tone, "ahead");
  assert.deepEqual(monthVerdict(ahead), { tone: "plain", text: "Ahead of pace: $600 left, about $28 a day for the rest of the month" });
  assert.deepEqual(monthVerdict({ spentCents: 154_000, planCents: 150_000, day: 20, days: 30 }), { tone: "warn", text: "$40 over this month's plan" });
});

test("month: over the plan by cents is still over; spent exactly is all spent", () => {
  assert.deepEqual(monthVerdict({ spentCents: 150_001, planCents: 150_000, day: 30, days: 30 }), { tone: "warn", text: "$0.01 over this month's plan" });
  assert.equal(monthVerdict({ spentCents: 150_000, planCents: 150_000, day: 30, days: 30 }).text, "On pace: the plan is all spent");
});

test("month: the last day of the month", () => {
  assert.equal(monthVerdict({ spentCents: 145_000, planCents: 150_000, day: 31, days: 31 }).text, "On pace: $50 left for today, the last day");
});

test("month: no plan, the plan not shown, or no day of the month, no line", () => {
  assert.equal(monthVerdict({ spentCents: 40_000, planCents: 150_000, percent: 27 }), null);
  assert.equal(monthVerdict({ spentCents: 40_000, planCents: null, day: 10, days: 30 }), null);
  assert.equal(monthVerdict({ spentCents: 40_000, planCents: 150_000, day: 10, days: 30 }, false), null);
  assert.equal(monthVerdict(null), null);
});

test("accounts: debt and net worth since the first recorded day", () => {
  const first = { date: "2026-11-01", netWorthCents: -150_000_00, debtCents: 160_000_00 };
  const now = { netWorthCents: -149_100_00, debtCents: 158_800_00 };
  assert.deepEqual(accountsVerdict(now, first, "2026-12-18"), { tone: "gain", text: "Debt down $1,200, net worth up $900 since Nov 1" });
  // Debt up is never good news, even if net worth rose.
  assert.equal(accountsVerdict({ netWorthCents: -149_000_00, debtCents: 160_500_00 }, first, "2026-12-18").tone, "plain");
  assert.equal(accountsVerdict({ netWorthCents: -150_400_00, debtCents: 159_000_00 }, first, "2026-12-18").text, "Debt down $1,000, net worth down $400 since Nov 1");
});

test("accounts: no debt leaves debt out; a change under a dollar is about the same; another year is named", () => {
  assert.equal(accountsVerdict({ netWorthCents: 2_500_00, debtCents: 0 }, { date: "2026-12-01", netWorthCents: 2_000_00, debtCents: 0 }, "2026-12-18").text, "Net worth up $500 since Dec 1");
  assert.equal(accountsVerdict({ netWorthCents: 2_000_40, debtCents: 1_000_00 }, { date: "2026-12-01", netWorthCents: 2_000_00, debtCents: 1_000_00 }, "2026-12-18").text, "Debt unchanged, net worth about the same since Dec 1");
  assert.equal(accountsVerdict({ netWorthCents: 2_000_00, debtCents: 0 }, { date: "2025-12-20", netWorthCents: 2_000_00, debtCents: 0 }, "2026-01-05").text, "Net worth unchanged since Dec 20, 2025");
});

test("accounts: no history, or history that starts today or later, no line", () => {
  const now = { netWorthCents: 100, debtCents: 0 };
  assert.equal(accountsVerdict(now, null, "2026-12-18"), null);
  assert.equal(accountsVerdict(now, { date: "2026-12-18", netWorthCents: 0, debtCents: 0 }, "2026-12-18"), null);
  assert.equal(accountsVerdict(now, { date: "2026-12-19", netWorthCents: 0, debtCents: 0 }, "2026-12-18"), null);
  assert.equal(accountsVerdict(now, { date: "bad", netWorthCents: 0, debtCents: 0 }, "2026-12-18"), null);
});

const BILLS = [
  { id: "b1", name: "Internet (example)", amountCents: 6_000, dueDate: "2026-11-12", recurrence: "monthly" },
  { id: "b2", name: "Phone (example)", amountCents: 6_800, dueDate: "2026-11-16", recurrence: "monthly" },
  { id: "b3", name: "Rent (example)", amountCents: 150_000, dueDate: "2026-12-01", recurrence: "monthly" },
];

test("bills: what autopays in the next 7 days, today included", () => {
  // Nov 10 through Nov 16.
  assert.deepEqual(billsVerdict(BILLS, "2026-11-10"), { tone: "plain", text: "$128 autopays in the next 7 days, 2 bills" });
  // Nov 11 through Nov 17: same two. Nov 13 through 19: only the phone.
  assert.equal(billsVerdict(BILLS, "2026-11-13").text, "$68 autopays in the next 7 days, 1 bill");
  // A bill due today counts; the 8th day does not.
  assert.equal(billsVerdict([{ ...BILLS[0], dueDate: "2026-11-10" }], "2026-11-10").text, "$60 autopays in the next 7 days, 1 bill");
  assert.equal(billsVerdict([{ ...BILLS[0], dueDate: "2026-11-17" }], "2026-11-10").text, "Nothing autopays in the next 7 days");
});

test("bills: a past stored date rolls forward; cents add up; none at all is no line", () => {
  // Stored Oct 12, monthly: next is Nov 12.
  assert.equal(billsVerdict([{ ...BILLS[0], dueDate: "2026-10-12", amountCents: 5_999 }], "2026-11-10").text, "$59.99 autopays in the next 7 days, 1 bill");
  assert.equal(billsVerdict([], "2026-11-10"), null);
  assert.equal(billsVerdict(BILLS, ""), null);
});

test("goals: months left counts whole monthly contributions before the date", () => {
  assert.equal(monthsLeft("2026-11-10", "2027-08-01"), 8);
  assert.equal(monthsLeft("2026-11-10", "2027-08-10"), 9);
  assert.equal(monthsLeft("2026-11-10", "2026-11-30"), 0);
  assert.equal(monthsLeft("2026-11-10", "2026-01-01"), 0);
  assert.equal(monthsLeft("2026-11-10", ""), null);
});

const GOALS = [
  // $8,400 + $220 × 9 = $10,380 < $12,600: behind.
  { slug: "a", name: "Emergency fund", savedCents: 840_000, targetCents: 1_260_000, monthlyCents: 22_000, targetDate: "2027-08-10" },
  // $2,240 + $700 × 9 = $8,540 ≥ $8,000: on track.
  { slug: "b", name: "Move fund", savedCents: 224_000, targetCents: 800_000, monthlyCents: 70_000, targetDate: "2027-08-10" },
  // Already reached, no monthly: on track.
  { slug: "c", name: "Laptop", savedCents: 150_000, targetCents: 150_000, monthlyCents: 0, targetDate: "2027-01-01" },
  // Exactly enough: on track.
  { slug: "d", name: "Trip", savedCents: 0, targetCents: 120_000, monthlyCents: 10_000, targetDate: "2027-11-10" },
];

test("goals: on track for 3 of 4, naming the one behind", () => {
  assert.equal(goalOnTrack(GOALS[0], "2026-11-10"), false);
  assert.equal(goalOnTrack(GOALS[1], "2026-11-10"), true);
  assert.equal(goalOnTrack(GOALS[2], "2026-11-10"), true);
  assert.equal(goalOnTrack(GOALS[3], "2026-11-10"), true);
  assert.deepEqual(goalsVerdict(GOALS, "2026-11-10"), { tone: "plain", text: "On track for 3 of 4 · Emergency fund is behind" });
  assert.equal(goalsVerdict(GOALS.slice(1), "2026-11-10").text, "On track for all 3 goals");
});

test("goals: goals with no date or no monthly amount count neither way", () => {
  const noDate = { slug: "x", name: "Someday", savedCents: 0, targetCents: 500_000, monthlyCents: 10_000 };
  const noMonthly = { slug: "y", name: "Car", savedCents: 0, targetCents: 500_000, monthlyCents: 0, targetDate: "2027-06-01" };
  assert.equal(goalOnTrack(noDate, "2026-11-10"), null);
  assert.equal(goalOnTrack(noMonthly, "2026-11-10"), null);
  assert.equal(goalsVerdict([noDate, noMonthly], "2026-11-10"), null);
  assert.equal(goalsVerdict([...GOALS, noDate], "2026-11-10").text, "On track for 3 of 4 with a date · Emergency fund is behind");
  assert.equal(goalsVerdict([GOALS[1], noDate], "2026-11-10").text, "Move fund is on track");
  assert.equal(goalsVerdict([GOALS[1], GOALS[2], noMonthly], "2026-11-10").text, "On track for both goals with a date and amount");
});

test("goals: several behind, a passed date, and paused goals", () => {
  const late = { slug: "z", name: "Old plan", savedCents: 10_000, targetCents: 50_000, monthlyCents: 5_000, targetDate: "2026-10-01" };
  const behind2 = { ...GOALS[0], slug: "e", name: "Car" };
  assert.equal(goalOnTrack(late, "2026-11-10"), false);
  assert.equal(goalsVerdict([GOALS[0], behind2, GOALS[1]], "2026-11-10").text, "On track for 1 of 3 · Emergency fund and Car are behind");
  assert.equal(goalsVerdict([GOALS[0], behind2, late, GOALS[1]], "2026-11-10").text, "On track for 1 of 4 · Emergency fund and 2 more are behind");
  assert.equal(goalsVerdict([{ ...GOALS[0], status: "paused" }, GOALS[1]], "2026-11-10").text, "Move fund is on track");
  assert.equal(goalsVerdict([GOALS[0], behind2], "2026-11-10").text, "Behind on both goals");
  assert.equal(goalsVerdict([], "2026-11-10"), null);
});

// The accounts answer carries the first recorded day of balance history, only when it is before today.
async function balanceSinceOn(store, headers, limiter) {
  const first = Date.parse("2026-11-02T17:00:00Z");
  const later = Date.parse("2026-11-10T17:00:00Z");
  const before = await handleFinanceAccounts(headers, ENV, store, limiter, later, "direct");
  assert.equal(before.status, 200);
  assert.equal(before.body.balanceSince, undefined, "no history yet, no line");
  // Overview's first read of a day records that day's balances (dated by the real clock).
  assert.equal((await handleFinanceOverview(headers, ENV, store, limiter, first, "direct")).status, 200);
  const sameDay = await handleFinanceAccounts(headers, ENV, store, limiter, first, "direct");
  assert.equal(sameDay.body.balanceSince, undefined, "history that starts today says nothing yet");
  const listed = await handleFinanceAccounts(headers, ENV, store, limiter, later, "direct");
  assert.equal(listed.body.balanceSince.date, "2026-11-02");
  assert.equal(listed.body.balanceSince.netWorthCents, listed.body.netWorthCents, "balances have not moved since");
  const verdict = accountsVerdict({ netWorthCents: listed.body.netWorthCents, debtCents: listed.body.balanceSince.debtCents }, listed.body.balanceSince, "2026-11-10");
  assert.equal(verdict.text, "Debt unchanged, net worth unchanged since Nov 2");
  // An asOf before the first recorded day leaves it out.
  const early = await handleFinanceAccounts(headers, ENV, store, limiter, later, "direct", "http://localhost/api/finance/accounts?asOf=2026-11-01T17:00:00Z");
  assert.equal(early.body.balanceSince, undefined);
}

test("accounts API: balance history since its first recorded day, in memory", async () => {
  const store = installMemoryFinance(createStore());
  const session = login({ username: "synthetic", password: "synthetic", device_label: "verdicts" }, ENV, store, Date.parse("2026-11-02T17:00:00Z"));
  const headers = new Headers({ cookie: `joehub_session=${session.cookie}` });
  await balanceSinceOn(store, headers, createLimiter(60));
});

test("accounts API: balance history since its first recorded day, on sqlite", async () => {
  const client = createClient({ url: ":memory:" });
  await migrateLibsql({ client, url: ":memory:", test: true });
  const store = createSqliteStore({ client, env: ENV });
  assert.equal(await store.financeBalanceFirst(), null);
  await store.financeOverview(Date.parse("2026-11-02T17:00:00Z"), "", "YTD", Date.parse("2026-11-02T17:00:00Z"));
  await store.financeOverview(Date.parse("2026-11-05T17:00:00Z"), "", "YTD", Date.parse("2026-11-05T17:00:00Z"));
  const first = await store.financeBalanceFirst();
  assert.equal(first.date, "2026-11-02");
  assert.ok(Number.isInteger(first.netWorthCents) && Number.isInteger(first.debtCents));
});

test("the week's answer carries the day it was read for", () => {
  const body = categoriesSnapshot(SEED_TRANSACTIONS, Date.parse("2026-11-12T15:00:00-05:00"), "week");
  assert.equal(body.today, "2026-11-12");
  assert.equal(body.weekStart, "2026-11-09");
});

test("the accounts read still answers when the first balance day can't be read", async () => {
  for (const broken of [() => Promise.reject(new Error("down")), () => { throw new Error("down"); }]) {
    const store = installMemoryFinance(createStore());
    store.financeBalanceFirst = broken;
    const env = { NODE_ENV: "development", JOEHUB_DEV_AUTH: "1", JOEHUB_SESSION_SECRET: "verdicts-secret-value" };
    const now = Date.parse("2026-11-10T15:00:00Z");
    const session = login({ username: "synthetic", password: "synthetic", device_label: "verdicts" }, env, store, now);
    const headers = new Headers({ cookie: `joehub_session=${session.cookie}` });
    const answer = await handleFinanceAccounts(headers, env, store, createLimiter(60), now, "direct", "http://127.0.0.1/api/finance/accounts");
    assert.equal(answer.status, 200);
    assert.equal(answer.body.balanceSince, undefined);
  }
});
