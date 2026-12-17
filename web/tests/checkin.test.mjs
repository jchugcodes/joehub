import assert from "node:assert/strict";
import test from "node:test";
import {
  checkinHeading,
  checkinItems,
  daysBetween,
  dismiss,
  dismissKey,
  isDismissed,
  monthCheck,
  nextUp,
  todaysDismissals,
} from "../lib/checkin.mjs";
import { handleFinanceOverview } from "../lib/api.mjs";
import { installMemoryFinance } from "../lib/finance.mjs";
import { createLimiter } from "../lib/ratelimit.mjs";
import { createStore, login } from "../lib/sessions.mjs";

// Fictional figures only.
const TODAY = "2026-12-17"; // a Thursday

const BILLS = [
  { id: "bill-rent", name: "Rent (example)", amountCents: 120_000, dueDate: "2026-12-01", recurrence: "monthly" },
  { id: "bill-water", name: "Water (example)", amountCents: 4_210, dueDate: "2026-11-21", recurrence: "monthly" },
  { id: "bill-gym", name: "Gym (example)", amountCents: 3_000, dueDate: "2026-11-17", recurrence: "monthly" },
];

const CAPS = [
  { slug: "groceries", name: "Groceries", spentCents: 9_000, capCents: 12_000, state: "under" },
  { slug: "dining", name: "Dining Out", spentCents: 9_200, capCents: 8_000, state: "over" },
  { slug: "fun", name: "Fun", spentCents: 0, capCents: null, state: "none" },
];

const ACCOUNTS = [
  { id: "a1", name: "Checking (example)", stale: true, closed: false, balanceAsOf: "2026-12-08T14:00:00.000Z" },
  { id: "a2", name: "Savings (example)", stale: true, closed: false, balanceAsOf: "2026-12-14T14:00:00.000Z" },
  { id: "a3", name: "Card (example)", stale: false, closed: false, balanceAsOf: "2026-12-17T14:00:00.000Z" },
  { id: "a4", name: "Old (example)", stale: true, closed: true, balanceAsOf: "2026-10-01T14:00:00.000Z" },
];

test("heading names the Detroit weekday", () => {
  assert.equal(checkinHeading("2026-12-17"), "Thursday check-in");
  assert.equal(checkinHeading("2026-12-16"), "Wednesday check-in");
  assert.equal(checkinHeading(""), "Check-in");
});

test("on pace: one sentence with spent, plan and days to go", () => {
  const check = monthCheck({ spentCents: 41_200, planCents: 143_000, day: 17, days: 31 });
  assert.equal(check.tone, "pace");
  assert.equal(check.text, "You're on pace this month: $412 spent of $1,430, with 14 days to go.");
  assert.equal(check.bar.fill, 29);
  assert.equal(check.bar.elapsedPercent, 55);
  assert.equal(check.bar.over, false);
});

test("ahead of pace stays under plan but says so", () => {
  const check = monthCheck({ spentCents: 100_000, planCents: 143_000, day: 10, days: 31 });
  assert.equal(check.tone, "ahead");
  assert.equal(check.text, "You're spending ahead of pace: $1,000 of $1,430 so far, with 21 days to go.");
  assert.equal(check.bar.over, false);
});

test("exactly at the month's pace counts as on pace", () => {
  // $310 of $310 by day 31 of 31, and $100 of $310 on day 10: the same share as the month gone.
  assert.equal(monthCheck({ spentCents: 10_000, planCents: 31_000, day: 10, days: 31 }).tone, "pace");
  assert.equal(monthCheck({ spentCents: 10_001, planCents: 31_000, day: 10, days: 31 }).tone, "ahead");
});

test("over plan: warn tone, bar full and marked over", () => {
  const check = monthCheck({ spentCents: 152_000, planCents: 143_000, day: 28, days: 31 });
  assert.equal(check.tone, "over");
  assert.equal(check.text, "You're over plan this month: $1,520 spent of $1,430, with 3 days to go.");
  assert.equal(check.bar.fill, 100);
  assert.equal(check.bar.spentPercent, 106);
  assert.equal(check.bar.over, true);
});

test("no plan, or a hidden plan: spent so far and days left, no bar", () => {
  const none = monthCheck({ spentCents: 41_250, planCents: null, day: 30, days: 31 });
  assert.equal(none.tone, "plain");
  assert.equal(none.text, "You've spent $413 so far this month, with 1 day to go.");
  assert.equal(none.bar, null);
  const hidden = monthCheck({ spentCents: 41_200, planCents: 143_000, day: 17, days: 31 }, false);
  assert.equal(hidden.tone, "plain");
  assert.equal(hidden.bar, null);
});

test("last day of the month says so instead of zero days", () => {
  const check = monthCheck({ spentCents: 120_000, planCents: 143_000, day: 31, days: 31 });
  assert.equal(check.text, "You're on pace this month: $1,200 spent of $1,430, on the last day of the month.");
  assert.equal(check.bar.elapsedPercent, 100);
  const feb = monthCheck({ spentCents: 0, planCents: null, day: 28, days: 28 });
  assert.equal(feb.text, "You've spent $0 so far this month, on the last day of the month.");
});

test("items: over cap, bill soon, stale, sort, in that order and at most three", () => {
  const items = checkinItems({ today: TODAY, caps: CAPS, bills: BILLS, accounts: ACCOUNTS, reviewCount: 5 });
  assert.deepEqual(
    items.map((item) => item.kind),
    ["caps", "bill", "stale"],
  );
  const [caps, bill, stale] = items;
  assert.equal(caps.title, "Dining Out is over its cap");
  assert.equal(caps.why, "$12 over this week's $80");
  assert.equal(caps.tone, "warn");
  assert.equal(caps.action, "View");
  // Gym autopays Dec 17 (today), Water Dec 21 (four days out, not soon).
  assert.equal(bill.title, "Gym (example) autopays today");
  assert.equal(bill.billId, "bill-gym");
  assert.equal(bill.tone, "plain");
  // Only the checking balance is a week old; savings is 3 days old and the closed account never counts.
  assert.equal(stale.title, "Update 1 balance");
  assert.equal(stale.why, "Not updated since Dec 8");
});

test("sort item shows the review count and drops out at zero", () => {
  const items = checkinItems({ today: TODAY, reviewCount: 1 });
  assert.equal(items.length, 1);
  assert.equal(items[0].title, "Sort 1 new transaction");
  assert.equal(items[0].action, "Start");
  assert.equal(checkinItems({ today: TODAY, reviewCount: 0 }).length, 0);
  assert.equal(checkinItems({ today: TODAY, reviewCount: null }).length, 0);
});

test("several buckets over: one item that names the worst", () => {
  const caps = [...CAPS, { slug: "shop", name: "Shopping", spentCents: 12_000, capCents: 7_500, state: "over" }];
  const [item] = checkinItems({ today: TODAY, caps });
  assert.equal(item.title, "2 buckets are over their caps");
  assert.equal(item.why, "Shopping is $45 over, the most this week");
});

test("bill due today is offered, a bill in 4 days is not, 3 days is", () => {
  const bill = (dueDate) => [{ id: "b", name: "Phone (example)", amountCents: 6_500, dueDate, recurrence: "monthly" }];
  assert.equal(checkinItems({ today: TODAY, bills: bill("2026-12-17") })[0].title, "Phone (example) autopays today");
  assert.equal(checkinItems({ today: TODAY, bills: bill("2026-12-18") })[0].title, "Phone (example) autopays tomorrow");
  assert.equal(checkinItems({ today: TODAY, bills: bill("2026-12-20") })[0].title, "Phone (example) autopays Sunday");
  assert.equal(checkinItems({ today: TODAY, bills: bill("2026-12-21") }).length, 0);
  // An ended installment autopays nothing.
  assert.equal(checkinItems({ today: TODAY, bills: [{ ...bill("2026-12-18")[0], endsAfter: 0 }] }).length, 0);
});

test("two bills soon: the first one, with how many more", () => {
  const bills = [
    { id: "b1", name: "Phone (example)", amountCents: 6_500, dueDate: "2026-12-19", recurrence: "monthly" },
    { id: "b2", name: "Internet (example)", amountCents: 7_000, dueDate: "2026-12-18", recurrence: "monthly" },
  ];
  const [item] = checkinItems({ today: TODAY, bills });
  assert.equal(item.title, "Internet (example) autopays tomorrow");
  assert.equal(item.why, "$70 · 1 more in the next 3 days");
});

test("dismissing one bill leaves the next bill due soon", () => {
  const bills = [
    { id: "b1", name: "Phone (example)", amountCents: 6_500, dueDate: "2026-12-19", recurrence: "monthly" },
    { id: "b2", name: "Internet (example)", amountCents: 7_000, dueDate: "2026-12-18", recurrence: "monthly" },
  ];
  const [item] = checkinItems({ today: TODAY, bills, dismissed: dismiss([], "bill:b2", TODAY) });
  assert.equal(item.id, "bill:b1");
  assert.match(item.title, /^Phone \(example\) autopays /);
  assert.equal(item.why, "$65 · check there is enough");
});

test("dismissed today hides an item; dismissed yesterday does not", () => {
  const today = dismiss([], "review", TODAY);
  assert.deepEqual(today, ["review@2026-12-17"]);
  assert.equal(isDismissed(today, "review", TODAY), true);
  assert.equal(checkinItems({ today: TODAY, reviewCount: 3, dismissed: today }).length, 0);
  const yesterday = [dismissKey("review", "2026-12-16")];
  assert.equal(isDismissed(yesterday, "review", TODAY), false);
  assert.equal(checkinItems({ today: TODAY, reviewCount: 3, dismissed: yesterday }).length, 1);
});

test("a dismissed item lets the fourth one in, still three at most", () => {
  const all = { today: TODAY, caps: CAPS, bills: BILLS, accounts: ACCOUNTS, reviewCount: 5 };
  const items = checkinItems({ ...all, dismissed: dismiss([], "caps", TODAY) });
  assert.deepEqual(
    items.map((item) => item.kind),
    ["bill", "stale", "review"],
  );
});

test("dismissing drops earlier days and never repeats a key", () => {
  const stored = ["stale@2026-12-15", "review@2026-12-17", 7, null];
  assert.deepEqual(todaysDismissals(stored, TODAY), ["review@2026-12-17"]);
  assert.deepEqual(dismiss(stored, "review", TODAY), ["review@2026-12-17"]);
  assert.deepEqual(dismiss(stored, "stale", TODAY), ["review@2026-12-17", "stale@2026-12-17"]);
  assert.deepEqual(todaysDismissals("not a list", TODAY), []);
});

test("all caught up names the next autopay", () => {
  assert.equal(nextUp(BILLS, TODAY), "Next up: Gym (example) autopays today");
  assert.equal(nextUp([BILLS[0]], TODAY), "Next up: Rent (example) autopays Jan 1, 2027");
  assert.equal(nextUp([], TODAY), "Nothing coming up");
});

test("days between calendar days crosses months and years", () => {
  assert.equal(daysBetween("2026-12-30", "2027-01-02"), 3);
  assert.equal(daysBetween("2026-12-17", "2026-12-17"), 0);
  assert.equal(daysBetween("bad", "2026-12-17"), null);
});

test("overview carries the check-in's accounts and review count only when asked", async () => {
  const env = { JOEHUB_DEV_AUTH: "1", JOEHUB_SESSION_SECRET: "checkin-unit-secret-value", NODE_ENV: "development" };
  const now = Date.parse("2026-11-10T17:00:00Z");
  const store = installMemoryFinance(createStore());
  const limiter = createLimiter(60);
  const session = login({ username: "synthetic", password: "synthetic", device_label: "checkin" }, env, store, now);
  const headers = new Headers({ cookie: `joehub_session=${session.cookie}` });
  const base = "http://127.0.0.1/api/finance/overview?asOf=2026-11-10T17:00:00Z";
  const plain = await handleFinanceOverview(headers, env, store, limiter, now, "direct", base);
  assert.equal(plain.status, 200);
  assert.equal(plain.body.checkin, undefined);
  const withCheckin = await handleFinanceOverview(headers, env, store, limiter, now, "direct", `${base}&checkin=1`);
  assert.equal(withCheckin.status, 200);
  assert.ok(Array.isArray(withCheckin.body.checkin.accounts));
  assert.ok(withCheckin.body.checkin.accounts.length > 0);
  // Only what the check-in needs: no names or balances.
  assert.deepEqual(Object.keys(withCheckin.body.checkin.accounts[0]).sort(), ["balanceAsOf", "closed", "stale"]);
  assert.ok(Number.isInteger(withCheckin.body.checkin.reviewCount));
});
