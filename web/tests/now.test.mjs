import assert from "node:assert/strict";
import test from "node:test";
import {
  billsThrough,
  bucketColors,
  bucketTiles,
  calendarDays,
  horizon,
  isSpendable,
  nextMove,
  nextPayday,
  nowSnapshot,
  runway,
  safeToSpend,
  spendableCash,
} from "../lib/now.mjs";
import { handleFinanceOverview } from "../lib/api.mjs";
import { installMemoryFinance } from "../lib/finance.mjs";
import { createLimiter } from "../lib/ratelimit.mjs";
import { createStore, login } from "../lib/sessions.mjs";

// Fictional figures only. Dec 18, 2026 is a Friday in America/Detroit.
const NOW = Date.parse("2026-12-18T12:00:00-05:00");
const TODAY = "2026-12-18";

const acct = (id, type, balanceCents, extra = {}) => ({ id, name: `${id} (example)`, type, group: "Banking", balanceCents, ...extra });
const ACCOUNTS = [
  acct("chk", "checking", 123_456),
  acct("wallet", "cash", 8_000),
  acct("sav", "savings", 500_000),
  acct("old", "checking", 99_999, { closed: true }),
  acct("hidden", "checking", 77_700, { hiddenFromNetWorth: true }),
  { id: "card", name: "Card (example)", type: "credit card", group: "Credit", balanceCents: -20_000 },
];
const PAY = { id: "inc-pay", name: "Paycheck (example)", amountCents: 200_000, nextDate: "2026-12-25", recurrence: "biweekly", accountId: "chk" };
const BILLS = [
  { id: "b-rent", name: "Rent (example)", amountCents: 90_000, dueDate: "2026-12-20", recurrence: "monthly", accountId: "chk" },
  { id: "b-phone", name: "Phone (example)", amountCents: 6_500, dueDate: "2026-12-25", recurrence: "monthly", accountId: "chk" },
  { id: "b-gym", name: "Gym (example)", amountCents: 3_000, dueDate: "2026-12-26", recurrence: "monthly", accountId: "chk" },
  { id: "b-save", name: "Insurance (example)", amountCents: 12_000, dueDate: "2026-12-21", recurrence: "monthly", accountId: "sav" },
  { id: "b-card", name: "Streaming (example)", amountCents: 1_500, dueDate: "2026-12-19", recurrence: "monthly", accountId: "card" },
];

test("cash is checking plus wallet: savings, closed and hidden accounts stay out", () => {
  assert.equal(isSpendable(ACCOUNTS[0]), true);
  assert.equal(isSpendable(ACCOUNTS[1]), true);
  assert.equal(isSpendable(ACCOUNTS[2]), false);
  assert.equal(isSpendable(ACCOUNTS[3]), false);
  assert.equal(isSpendable(ACCOUNTS[4]), false);
  assert.equal(isSpendable(ACCOUNTS[5]), false);
  assert.deepEqual(spendableCash(ACCOUNTS), { cashCents: 131_456, count: 2 });
});

test("safe to spend: cash less bills through payday less set-asides, per day in whole cents", () => {
  const now = nowSnapshot({ accounts: ACCOUNTS, bills: BILLS, income: [PAY], setAsideCents: 10_000, now: NOW });
  assert.equal(now.today, TODAY);
  assert.equal(now.payday, "2026-12-25");
  assert.equal(now.days, 7);
  // Rent (Dec 20) and Phone (on payday, Dec 25) count. Gym is after payday; Insurance leaves savings; Streaming the card.
  assert.equal(now.billsCents, 96_500);
  assert.equal(now.cashCents, 131_456);
  assert.equal(now.setAsideCents, 10_000);
  assert.equal(now.safeCents, 131_456 - 96_500 - 10_000);
  assert.equal(now.perDayCents, Math.floor(24_956 / 7));
  assert.equal(now.perDayCents, 3_565);
  assert.equal(now.short, false);
  assert.equal(now.empty, false);
});

test("a bill due on payday counts before it; a bill the day after does not", () => {
  const reach = horizon([PAY], TODAY);
  const events = [
    { kind: "bill", date: "2026-12-25", amountCents: -6_500 },
    { kind: "bill", date: "2026-12-26", amountCents: -3_000 },
    { kind: "income", date: "2026-12-25", amountCents: 200_000 },
    { kind: "owed", date: "2026-12-22", amountCents: -1_000 },
  ];
  assert.equal(billsThrough(events, reach.end), 7_500);
});

test("payday tomorrow is one day; payday today has landed, so the clock runs to the next one", () => {
  const tomorrow = horizon([{ ...PAY, nextDate: "2026-12-19" }], TODAY);
  assert.equal(tomorrow.days, 1);
  assert.equal(tomorrow.end, "2026-12-19");
  const today = horizon([{ ...PAY, nextDate: TODAY }], TODAY);
  assert.equal(today.end, "2027-01-01");
  assert.equal(today.days, 14);
  // A bill due today is still counted when payday is today.
  const now = nowSnapshot({ accounts: ACCOUNTS, bills: [{ ...BILLS[0], dueDate: TODAY }], income: [{ ...PAY, nextDate: TODAY }], now: NOW });
  assert.equal(now.billsCents, 90_000);
  assert.equal(now.days, 14);
});

test("with two incomes the earliest payday wins; income with no amount is ignored", () => {
  const other = { id: "inc-side", name: "Side job (example)", amountCents: 30_000, nextDate: "2026-12-22", recurrence: "monthly", accountId: "chk" };
  assert.equal(nextPayday([PAY, other], TODAY).date, "2026-12-22");
  assert.equal(nextPayday([{ ...other, amountCents: 0 }], TODAY), null);
});

test("no income: a 14-day horizon and no payday", () => {
  const reach = horizon([], TODAY);
  assert.equal(reach.days, 14);
  assert.equal(reach.end, "2027-01-01");
  assert.equal(reach.payday, null);
  const now = nowSnapshot({ accounts: ACCOUNTS, bills: BILLS, income: [], now: NOW });
  assert.equal(now.payday, null);
  assert.equal(now.days, 14);
  // Rent, Phone and Gym all fall inside 14 days.
  assert.equal(now.billsCents, 99_500);
  assert.equal(now.perDayCents, Math.floor((131_456 - 99_500) / 14));
});

test("below zero is short: no per-day figure", () => {
  assert.deepEqual(safeToSpend({ cashCents: 50_000, billsCents: 60_000, setAsideCents: 5_000, days: 7 }), { safeCents: -15_000, perDayCents: 0, short: true });
  assert.deepEqual(safeToSpend({ cashCents: 700, billsCents: 0, setAsideCents: 0, days: 7 }), { safeCents: 700, perDayCents: 100, short: false });
  assert.deepEqual(safeToSpend({ cashCents: 1, billsCents: 0, setAsideCents: 0, days: 0 }), { safeCents: 1, perDayCents: 1, short: false });
  const now = nowSnapshot({ accounts: [acct("chk", "checking", 50_000)], bills: BILLS, income: [PAY], setAsideCents: 5_000, now: NOW });
  assert.equal(now.short, true);
  assert.equal(now.safeCents, 50_000 - 96_500 - 5_000);
  assert.equal(now.perDayCents, 0);
});

test("no checking or wallet account reads as empty", () => {
  const now = nowSnapshot({ accounts: [acct("sav", "savings", 500_000)], bills: BILLS, income: [PAY], now: NOW });
  assert.equal(now.empty, true);
  assert.equal(now.cashCents, 0);
  assert.equal(now.runway, null);
});

test("today is the Detroit calendar day, even after midnight UTC", () => {
  const late = Date.parse("2026-12-19T03:30:00Z"); // 10:30 PM on Dec 18 in Detroit
  const now = nowSnapshot({ accounts: ACCOUNTS, bills: [], income: [PAY], now: late });
  assert.equal(now.today, TODAY);
  assert.equal(now.days, 7);
});

test("last day of the month: a payday on the 31st steps to the next month's last day", () => {
  const monthly = { ...PAY, recurrence: "monthly", nextDate: "2027-01-31" };
  // Feb 28 is the shortened 31st, so that payday is today and has landed; the next is Mar 31.
  const reach = horizon([monthly], "2027-02-28");
  assert.equal(reach.end, "2027-03-31");
  assert.equal(reach.days, 31);
  const strip = calendarDays("2027-02-28", [], [monthly]);
  assert.deepEqual(strip.map((day) => day.day), [28, 1, 2, 3, 4, 5, 6, 7]);
  assert.equal(strip[0].events[0].kind, "payday");
  // Dec 31 to Jan 1 crosses the year.
  const year = horizon([{ ...PAY, nextDate: "2027-01-01" }], "2026-12-31");
  assert.equal(year.days, 1);
});

test("calendar strip: eight days, Now first, a dot per bill and a triangle for payday", () => {
  const strip = calendarDays(TODAY, BILLS, [{ ...PAY, nextDate: "2026-12-24" }]);
  assert.equal(strip.length, 8);
  assert.equal(strip[0].label, "Now");
  assert.equal(strip[0].date, TODAY);
  assert.equal(strip[1].label, "S");
  assert.equal(strip[7].date, "2026-12-25");
  // Every bill shows, whatever pays it.
  assert.deepEqual(strip[1].events.map((e) => e.name), ["Streaming (example)"]);
  assert.deepEqual(strip[2].events.map((e) => [e.kind, e.amountCents]), [["bill", 90_000]]);
  assert.deepEqual(strip[6].events.map((e) => e.kind), ["payday"]);
  assert.deepEqual(strip[7].events.map((e) => e.name), ["Phone (example)"]);
});

test("bucket tiles: capped buckets only, left of the cap, over past it, palette colors in a stable order", () => {
  const caps = [
    { slug: "groceries", name: "Groceries", spentCents: 6_000, capCents: 12_000 },
    { slug: "dining-out", name: "Dining Out", spentCents: 9_000, capCents: 8_000 },
    { slug: "coffee", name: "Coffee", spentCents: 0, capCents: 2_000 },
    { slug: "fun", name: "Fun", spentCents: 0, capCents: null },
    { slug: "other", name: "Other", spentCents: 500, capCents: 1_000 },
  ];
  const tiles = bucketTiles(caps);
  assert.deepEqual(tiles.map((tile) => tile.slug), ["groceries", "dining-out", "coffee", "other"]);
  assert.deepEqual(tiles.map((tile) => tile.color), ["var(--data-blue)", "var(--data-gold)", "var(--data-cyan)", "var(--data-slate)"]);
  assert.equal(tiles[0].leftCents, 6_000);
  assert.equal(tiles[0].pct, 50);
  assert.equal(tiles[0].over, false);
  assert.equal(tiles[1].over, true);
  assert.equal(tiles[1].leftCents, -1_000);
  assert.equal(tiles[1].pct, 100);
  // Fun keeps pink even when it comes first; an unknown bucket takes the first free color.
  assert.deepEqual(bucketColors(["fun", "pets", "groceries", "books"]), { fun: "pink", pets: "gold", groceries: "blue", books: "cyan" });
});

test("runway: 31 daily points from checking and wallet, the low point, paydays and bills", () => {
  const now = nowSnapshot({ accounts: ACCOUNTS, bills: BILLS, income: [PAY], now: NOW });
  const line = now.runway;
  assert.equal(line.points.length, 31);
  assert.equal(line.points[0], 131_456);
  // Rent leaves Dec 20 (day 2); Phone and the paycheck land Dec 25 (day 7).
  assert.equal(line.points[2], 131_456 - 90_000);
  assert.equal(line.low.date, "2026-12-20");
  assert.equal(line.low.cents, 41_456);
  assert.deepEqual(line.paydays, [7, 21]);
  assert.ok(line.bills.some((bill) => bill.at === 2 && bill.big));
  // The insurance bill paid from savings is not on the line.
  assert.ok(!line.bills.some((bill) => bill.at === 3));
  assert.equal(runway({ daily: [] }), null);
});

test("next move: over a cap first, then a bill within three days, then old balances; never the sort queue", () => {
  const caps = [{ slug: "dining-out", name: "Dining Out", spentCents: 9_000, capCents: 8_000, state: "over" }];
  assert.equal(nextMove({ today: TODAY, caps, bills: BILLS, accounts: [] }).kind, "caps");
  const bill = nextMove({ today: TODAY, caps: [], bills: BILLS, accounts: [] });
  assert.equal(bill.kind, "bill");
  assert.equal(bill.title, "Streaming (example) autopays tomorrow");
  assert.equal(bill.billId, "b-card");
  const stale = [{ id: "chk", stale: true, closed: false, balanceAsOf: "2026-12-01T14:00:00.000Z" }];
  assert.equal(nextMove({ today: TODAY, caps: [], bills: [], accounts: stale }).kind, "stale");
  assert.equal(nextMove({ today: TODAY, caps: [], bills: [], accounts: [] }), null);
});

test("overview carries Now only when asked, in one answer", async () => {
  const env = { JOEHUB_DEV_AUTH: "1", JOEHUB_SESSION_SECRET: "now-unit-secret-value", NODE_ENV: "development" };
  const now = Date.parse("2026-11-10T17:00:00Z");
  const store = installMemoryFinance(createStore());
  const limiter = createLimiter(60);
  const session = login({ username: "synthetic", password: "synthetic", device_label: "now" }, env, store, now);
  const headers = new Headers({ cookie: `joehub_session=${session.cookie}` });
  const base = "http://127.0.0.1/api/finance/overview?asOf=2026-11-10T17:00:00Z";
  const plain = await handleFinanceOverview(headers, env, store, limiter, now, "direct", base);
  assert.equal(plain.status, 200);
  assert.equal(plain.body.now, undefined);
  const withNow = await handleFinanceOverview(headers, env, store, limiter, now, "direct", `${base}&now=1`);
  assert.equal(withNow.status, 200);
  const part = withNow.body.now;
  assert.equal(part.today, "2026-11-10");
  assert.ok(Number.isInteger(part.safeCents));
  assert.equal(part.safeCents, part.cashCents - part.billsCents - part.setAsideCents);
  assert.equal(part.calendar.length, 15, "no income yet: two weeks and a day");
  assert.ok(Number.isInteger(part.reviewCount));
  // The synthetic savings accounts are not in cash.
  const accounts = (await store.financeAccounts(now)).accounts;
  const checking = accounts.filter((account) => isSpendable(account)).reduce((sum, account) => sum + account.balanceCents, 0);
  assert.equal(part.cashCents, checking);
});

test("the strip runs from today through payday, eight days at least and fifteen at most", () => {
  const near = nowSnapshot({ accounts: ACCOUNTS, bills: BILLS, income: [{ ...PAY, nextDate: "2026-12-20" }], now: NOW });
  assert.equal(near.calendar.length, 8);
  const far = nowSnapshot({ accounts: ACCOUNTS, bills: BILLS, income: [{ ...PAY, nextDate: "2026-12-29" }], now: NOW });
  assert.equal(far.calendar.length, 12);
  assert.equal(far.calendar.at(-1).date, "2026-12-29");
  const none = nowSnapshot({ accounts: ACCOUNTS, bills: BILLS, income: [], now: NOW });
  assert.equal(none.calendar.length, 15);
});
