import assert from "node:assert/strict";
import test from "node:test";
import { checkinItems, daysBetween } from "../lib/checkin.mjs";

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

test("days between calendar days crosses months and years", () => {
  assert.equal(daysBetween("2026-12-30", "2027-01-02"), 3);
  assert.equal(daysBetween("2026-12-17", "2026-12-17"), 0);
  assert.equal(daysBetween("bad", "2026-12-17"), null);
});
