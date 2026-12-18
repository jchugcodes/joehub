import assert from "node:assert/strict";
import test from "node:test";
import { buyAnswer, buyLine, firstBuyDay, priceFromInput, priceMax, roomToday } from "../lib/can-buy.mjs";
import { handleFinanceForecast } from "../lib/api.mjs";
import { installMemoryFinance } from "../lib/finance.mjs";
import { isSpendable } from "../lib/now.mjs";
import { createLimiter } from "../lib/ratelimit.mjs";
import { createStore, login } from "../lib/sessions.mjs";

// Fictional figures only. Dec 18, 2026 is a Friday in America/Detroit.
const NOW = Date.parse("2026-12-18T12:00:00-05:00");
const TODAY = "2026-12-18";

const acct = (id, type, balanceCents, extra = {}) => ({ id, name: `${id} (example)`, type, group: "Banking", balanceCents, ...extra });
const bill = (id, dueDate, amountCents, extra = {}) => ({ id, name: `${id} (example)`, amountCents, dueDate, recurrence: "monthly", accountId: "chk", ...extra });
const pay = (nextDate, amountCents, extra = {}) => ({ id: "inc-pay", name: "Paycheck (example)", amountCents, nextDate, recurrence: "monthly", accountId: "chk", ...extra });

function line({ cash = 50_000, bills = [], income = [], setAsideCents = 0, accounts, now = NOW } = {}) {
  return buyLine({ accounts: accounts || [acct("chk", "checking", cash)], bills, income, setAsideCents, now });
}

test("a line has 31 Detroit days from today, ends and lows in cents", () => {
  const result = line({ cash: 50_000, bills: [bill("rent", "2026-12-20", 30_000)], income: [pay("2026-12-25", 100_000)] });
  assert.equal(result.today, TODAY);
  assert.equal(result.points.length, 31);
  assert.equal(result.points[0].date, TODAY);
  assert.equal(result.points[30].date, "2027-01-17");
  assert.equal(result.points[2].endCents, 20_000);
  assert.equal(result.points[7].endCents, 120_000);
  assert.ok(result.points.every((point) => Number.isInteger(point.endCents) && Number.isInteger(point.lowCents)));
});

test("Detroit day: 11:30 pm on Dec 17 in Detroit is still Dec 17, though it is Dec 18 in UTC", () => {
  const late = Date.parse("2026-12-18T04:30:00Z");
  const result = line({ now: late, bills: [bill("rent", "2026-12-18", 10_000)] });
  assert.equal(result.today, "2026-12-17");
  assert.equal(result.points[1].date, "2026-12-18");
  assert.equal(result.points[0].endCents, 50_000);
  assert.equal(result.points[1].endCents, 40_000);
});

test("yes today when the price fits under every day's balance less set-asides", () => {
  const result = line({ cash: 50_000, bills: [bill("rent", "2026-12-20", 30_000)] });
  // Lowest is $200 after rent, all month.
  assert.equal(roomToday(result), 20_000);
  assert.equal(firstBuyDay(result, 20_000), 0, "exactly the room fits: the edge counts");
  assert.equal(firstBuyDay(result, 20_001), -1, "one cent over never fits with no payday");
  const answer = buyAnswer(result, 15_000);
  assert.equal(answer.answer, "today");
  assert.equal(answer.date, TODAY);
  assert.equal(answer.spareCents, 5_000);
  assert.equal(answer.shortCents, 0);
  assert.equal(answer.low.date, "2026-12-20");
  assert.equal(answer.low.cents, 5_000);
  assert.equal(answer.covered, true);
});

test("wait until payday when today's cash cannot cover the bills and the price", () => {
  const result = line({ cash: 50_000, bills: [bill("rent", "2026-12-20", 40_000)], income: [pay("2026-12-24", 100_000)] });
  const answer = buyAnswer(result, 30_000);
  assert.equal(answer.answer, "wait");
  assert.equal(answer.day, 6);
  assert.equal(answer.date, "2026-12-24");
  assert.equal(answer.shortCents, 20_000, "today there is $100 of room, so $300 is $200 short");
  assert.equal(answer.covered, false, "bought today, the line drops under the floor");
});

test("the last day of the window is an edge: a payday on day 30 still answers", () => {
  const result = line({ cash: 10_000, income: [pay("2027-01-17", 100_000)] });
  assert.equal(firstBuyDay(result, 50_000), 30);
  assert.equal(buyAnswer(result, 50_000).date, "2027-01-17");
  // A payday on day 31 is outside the line.
  const outside = line({ cash: 10_000, income: [pay("2027-01-18", 100_000)] });
  assert.equal(buyAnswer(outside, 50_000).answer, "never");
  assert.equal(buyAnswer(outside, 50_000).date, null);
});

test("a bill due on payday is paid before the deposit lands", () => {
  // $100 today; on Dec 25 rent of $400 and a $1,000 paycheck. The morning of payday dips to -$300.
  const result = line({ cash: 10_000, bills: [bill("rent", "2026-12-25", 40_000)], income: [pay("2026-12-25", 100_000)] });
  const payday = result.points.find((point) => point.date === "2026-12-25");
  assert.equal(payday.lowCents, -30_000);
  assert.equal(payday.endCents, 70_000);
  // Even $1 does not fit today: the bill on payday is not covered before the deposit.
  assert.equal(buyAnswer(result, 100).answer, "wait");
  assert.equal(buyAnswer(result, 100).date, "2026-12-25");
  // After it lands, $700 fits; $700.01 does not.
  assert.equal(firstBuyDay(result, 70_000), 7);
  assert.equal(firstBuyDay(result, 70_001), -1);
});

test("set-asides stay whole on every day", () => {
  const result = line({ cash: 50_000, bills: [bill("rent", "2026-12-22", 20_000)], income: [pay("2026-12-31", 40_000)], setAsideCents: 25_000 });
  assert.equal(result.setAsideCents, 25_000);
  // After rent: $300. Over $250 set aside, $50 is free until payday.
  assert.equal(roomToday(result), 5_000);
  assert.equal(buyAnswer(result, 5_000).answer, "today");
  const later = buyAnswer(result, 30_000);
  assert.equal(later.answer, "wait");
  assert.equal(later.date, "2026-12-31");
  assert.ok(later.spareCents >= 0);
  // Without the set-aside the same price fits today.
  assert.equal(buyAnswer(line({ cash: 50_000, bills: [bill("rent", "2026-12-22", 20_000)] }), 30_000).answer, "today");
});

test("savings are left out: only checking and wallet count, and savings bills are not counted", () => {
  const accounts = [acct("chk", "checking", 20_000), acct("wallet", "cash", 5_000), acct("sav", "savings", 900_000)];
  const result = buyLine({ accounts, bills: [bill("ins", "2026-12-21", 12_000, { accountId: "sav" })], income: [], setAsideCents: 0, now: NOW });
  assert.equal(result.startCents, 25_000);
  assert.equal(result.events.length, 0);
  assert.ok(result.unknowns.some((item) => item.billId === "ins"));
  assert.equal(buyAnswer(result, 25_000).answer, "today");
  assert.equal(buyAnswer(result, 25_001).answer, "never");
});

test("cents are exact and a price of zero is yes today when nothing is short", () => {
  const result = line({ cash: 12_345, bills: [bill("odd", "2026-12-19", 2_345)] });
  assert.equal(roomToday(result), 10_000);
  assert.equal(buyAnswer(result, 10_000).answer, "today");
  assert.equal(buyAnswer(result, 10_001).answer, "never");
  assert.equal(buyAnswer(result, 0).answer, "today");
  assert.equal(buyAnswer(result, -50).priceCents, 0);
});

test("the line, the answer and the low point move together", () => {
  const result = line({ cash: 50_000, bills: [bill("rent", "2026-12-20", 30_000)], income: [pay("2026-12-26", 60_000)] });
  const small = buyAnswer(result, 10_000);
  const big = buyAnswer(result, 40_000);
  assert.deepEqual(small.ends.map((cents, at) => result.points[at].endCents - cents), new Array(31).fill(10_000));
  assert.equal(small.low.cents, 10_000);
  assert.equal(big.low.cents, -20_000);
  assert.equal(small.low.date, big.low.date);
  assert.equal(small.answer, "today");
  assert.equal(big.answer, "wait");
  assert.equal(big.date, "2026-12-26");
});

test("no checking or wallet means no line and never", () => {
  const result = buyLine({ accounts: [acct("sav", "savings", 100_000)], bills: [], income: [], now: NOW });
  assert.equal(result.empty, true);
  assert.deepEqual(result.points, []);
  assert.equal(firstBuyDay(result, 100), -1);
});

test("typed prices and the slider's top", () => {
  assert.equal(priceFromInput("420"), 42_000);
  assert.equal(priceFromInput("$1,200.5"), 120_050);
  assert.equal(priceFromInput(""), 0);
  assert.equal(priceFromInput("12.345"), null);
  assert.equal(priceFromInput("abc"), null);
  assert.equal(priceMax(line({ cash: 10_000 })), 50_000);
  assert.equal(priceMax(line({ cash: 123_456 })), 125_000);
});

test("the forecast route runs on checking and wallet and carries the set-asides", async () => {
  const env = { JOEHUB_DEV_AUTH: "1", JOEHUB_SESSION_SECRET: "can-buy-unit-secret-value", NODE_ENV: "development" };
  const now = Date.parse("2026-11-10T17:00:00Z");
  const store = installMemoryFinance(createStore());
  const session = login({ username: "synthetic", password: "synthetic", device_label: "buy" }, env, store, now);
  const headers = new Headers({ cookie: `joehub_session=${session.cookie}` });
  const result = await handleFinanceForecast(headers, env, store, createLimiter(60), now, "direct", "http://127.0.0.1/api/finance/forecast?asOf=2026-11-10T17:00:00Z");
  assert.equal(result.status, 200);
  const accounts = (await store.financeAccounts(now)).accounts;
  const checking = accounts.filter((account) => isSpendable(account)).reduce((sum, account) => sum + account.balanceCents, 0);
  assert.equal(result.body.startCents, checking);
  assert.equal(result.body.points.length, 31);
  assert.ok(Number.isInteger(result.body.setAsideCents));
});

test("already under the set-asides today: the gap counts toward the shortfall", () => {
  // $100 cash, $150 set aside, payday tomorrow. Buying $20 today is $70 short, not $20.
  const result = line({ cash: 10_000, setAsideCents: 15_000, income: [pay("2026-12-19", 100_000)] });
  assert.equal(roomToday(result), 0);
  const answer = buyAnswer(result, 2_000);
  assert.equal(answer.answer, "wait");
  assert.equal(answer.date, "2026-12-19");
  assert.equal(answer.shortCents, 7_000);
});
