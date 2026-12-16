import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@libsql/client";
import { installMemoryFinance } from "../lib/finance.mjs";
import { balanceSeries, balanceTotals, cardView, changeText, changeTone, chartXs, daysInMonth, flowSeries, historyNote, planDailyBalance, shownRange, toneClass, visibleRanges, withHeadline } from "../lib/headline.mjs";
import { easingFor, MOTION } from "../lib/motion.mjs";
import { createRuntime } from "../lib/store.mjs";
import { createUpstashStore } from "../lib/store-upstash.mjs";
import { migrateLibsql } from "../scripts/libsql-migrate.mjs";
import { startFakeUpstash } from "./support/fakes.mjs";

// Fictional figures only. The synthetic ledger is November 2026.
const AS_OF = Date.parse("2026-11-20T12:00:00-05:00");
// 11:30pm Dec 1 in Detroit is already Dec 2 in UTC; 12:30am Dec 2 in Detroit is the next day.
const DEC1_LATE = Date.parse("2026-12-02T04:30:00Z");
const DEC1_NOON = Date.parse("2026-12-01T17:00:00Z");
const DEC2_EARLY = Date.parse("2026-12-02T05:30:00Z");
const SEEDED = { NODE_ENV: "production" };

const ACCOUNTS = [
  { id: "a1", type: "checking", balanceCents: 120_050 },
  { id: "a2", type: "savings", balanceCents: 300_001 },
  { id: "a3", type: "cash", balanceCents: 4_99 },
  { id: "a4", type: "brokerage", balanceCents: 1_000_000 },
  { id: "a5", type: "credit card", balanceCents: 45_67 },
  { id: "a6", type: "student", balanceCents: 2_500_000 },
  { id: "a7", type: "loan", balanceCents: 99 },
  { id: "a8", type: "savings", balanceCents: 777_00, hiddenFromNetWorth: true },
  { id: "a9", type: "credit card", balanceCents: 9_999_00, closed: true },
];

function card(body, key) {
  return body.metrics.cards.find((item) => item.key === key);
}

test("cash, debt and net worth come from the roll-up and always reconcile", () => {
  const totals = balanceTotals(ACCOUNTS);
  assert.equal(totals.cashCents, 120_050 + 300_001 + 499);
  assert.equal(totals.debtCents, 4567 + 2_500_000 + 99);
  assert.equal(totals.assetsCents, totals.cashCents + 1_000_000);
  assert.equal(totals.netWorthCents, totals.assetsCents - totals.debtCents);
  assert.equal(totals.netWorthCents, 1_420_550 - 2_504_666);
});

test("the daily snapshot is written once per Detroit day and is idempotent", () => {
  const first = planDailyBalance([], ACCOUNTS, DEC1_NOON);
  assert.equal(first.write.date, "2026-12-01");
  const again = planDailyBalance(first.history, ACCOUNTS, DEC1_LATE);
  assert.equal(again.write, null, "11:30pm in Detroit is still Dec 1");
  assert.equal(again.history.length, 1);
  const next = planDailyBalance(again.history, ACCOUNTS, DEC2_EARLY);
  assert.equal(next.write.date, "2026-12-02");
  assert.equal(next.history.length, 2);
  assert.equal(planDailyBalance([], [], DEC1_NOON).write, null, "no accounts, nothing to record");
  // Today's row follows the figures; a past day is never rewritten.
  const moved = ACCOUNTS.map((account) => (account.id === "a1" ? { ...account, balanceCents: account.balanceCents + 1 } : account));
  const update = planDailyBalance(next.history, moved, DEC2_EARLY);
  assert.equal(update.write.date, "2026-12-02");
  assert.equal(update.write.cashCents, next.write.cashCents + 1);
  assert.deepEqual(update.history.map((row) => row.date), ["2026-12-01", "2026-12-02"]);
  assert.deepEqual(update.history[0], first.write);
  assert.equal(planDailyBalance(update.history, moved, DEC2_EARLY).write, null);

  const store = installMemoryFinance({});
  store.financeOverview(AS_OF, "", "YTD", DEC1_NOON);
  store.financeOverview(AS_OF, "", "YTD", DEC1_LATE);
  const view = store.financeOverview(Date.parse("2026-12-02T12:00:00-05:00"), "", "1W", DEC2_EARLY);
  const cash = card(view.body, "cash");
  assert.deepEqual(cash.points.map((point) => point.date), ["2026-12-01", "2026-12-02"]);
  assert.equal(cash.source, "daily");
});

test("a failed snapshot write never fails the Overview read", async () => {
  let reads = 0;
  const result = await withHeadline(
    { status: 200, body: { chart: { kind: "weekly", points: [] } } },
    {
      txns: [],
      now: DEC1_NOON,
      range: "1M",
      categories: [],
      accounts: ACCOUNTS,
      clock: DEC1_NOON,
      readHistory: async () => {
        reads += 1;
        throw new Error("read down");
      },
      writeOnce: async () => {
        throw new Error("write down");
      },
    },
  );
  assert.equal(reads, 1);
  assert.equal(result.status, 200);
  assert.equal(card(result.body, "cash").valueCents, balanceTotals(ACCOUNTS).cashCents);
  assert.equal(card(result.body, "cash").historyStart, "2026-12-01");
  assert.equal(card(result.body, "cash").points.length, 0);
});

test("Upstash keeps one key per day, rewrites only today's when it changes, and reads in one MGET", async () => {
  const fake = await startFakeUpstash();
  try {
    const store = createUpstashStore({ url: fake.url, token: fake.token, env: SEEDED });
    await store.financeOverview(AS_OF, "", "YTD", DEC1_NOON);
    await store.financeOverview(AS_OF, "", "YTD", DEC1_LATE);
    const writes = () => fake.commands.filter((args) => args[0] === "SET" && String(args[1]).startsWith("joehub:finance:balance:"));
    assert.equal(writes().length, 1, "same figures, same day: no second write");
    assert.equal(writes()[0][1], "joehub:finance:balance:2026-12-01");
    assert.ok(fake.commands.some((args) => args[0] === "SET" && args[1] === "joehub:finance:balance-first" && args[2] === JSON.stringify("2026-12-01")));
    // A balance changes later the same day: today's key follows it.
    const changed = await store.financePatchAccount("acct-cash", { balanceCents: 12_345 }, DEC1_NOON);
    assert.equal(changed.status, 200);
    const later = await store.financeOverview(AS_OF, "", "YTD", DEC1_LATE);
    assert.equal(writes().length, 2);
    assert.equal(writes()[1][1], "joehub:finance:balance:2026-12-01");
    assert.equal(writes()[1].length, 3, "a plain SET: today's key is replaced");
    assert.equal(JSON.parse(writes()[1][2]).cashCents, card(later.body, "cash").valueCents);
    // The next day writes its own key; Dec 1 is never written again.
    await store.financeOverview(Date.parse("2026-12-02T12:00:00-05:00"), "", "1W", DEC2_EARLY);
    assert.equal(writes().length, 3);
    assert.equal(writes()[2][1], "joehub:finance:balance:2026-12-02");
    // A settled read: the history comes back in one MGET (riding with no SMEMBERS), and nothing is written.
    const before = fake.commands.length;
    const view = await store.financeOverview(Date.parse("2026-12-02T12:00:00-05:00"), "", "1W", DEC2_EARLY);
    const read = fake.commands.slice(before);
    assert.equal(read.some((args) => args[0] === "SET" || args[0] === "SMEMBERS"), false);
    const balanceReads = read.filter((args) => args[0] === "MGET" && args.slice(1).some((key) => String(key).startsWith("joehub:finance:balance:")));
    assert.equal(balanceReads.length, 1);
    assert.ok(balanceReads[0].length - 1 <= 1 + 6 + 31, "only the days the 1W range needs");
    assert.deepEqual(card(view.body, "netWorth").points.map((point) => point.date), ["2026-12-01", "2026-12-02"]);
    assert.equal(card(view.body, "netWorth").source, "daily");
  } finally {
    await fake.stop();
  }
});

test("SQLite keeps one finance_blobs row per day", async () => {
  const fake = await startFakeUpstash();
  const client = createClient({ url: ":memory:" });
  await migrateLibsql({ client, url: ":memory:", test: true });
  try {
    const store = createRuntime(
      { ...SEEDED, UPSTASH_REDIS_REST_URL: fake.url, UPSTASH_REDIS_REST_TOKEN: fake.token, JOEHUB_BACKEND_FINANCE: "sqlite", JOEHUB_LIBSQL_URL: "libsql://example.turso.io" },
      { financeClient: client },
    ).store;
    await store.financeOverview(AS_OF, "", "YTD", DEC1_NOON);
    await store.financeOverview(AS_OF, "", "YTD", DEC1_LATE);
    await store.financeOverview(AS_OF, "", "YTD", DEC2_EARLY);
    const rows = await client.execute("SELECT key FROM finance_blobs WHERE key LIKE 'balance:%' ORDER BY key");
    assert.deepEqual(rows.rows.map((row) => String(row.key)), ["balance:2026-12-01", "balance:2026-12-02"]);
    // Today's row follows a change; yesterday's stays as it was.
    const dec1 = String((await client.execute("SELECT body FROM finance_blobs WHERE key = 'balance:2026-12-01'")).rows[0].body);
    assert.equal((await store.financePatchAccount("acct-cash", { balanceCents: 12_345 }, DEC2_EARLY)).status, 200);
    const view = await store.financeOverview(AS_OF, "", "YTD", DEC2_EARLY);
    const dec2 = JSON.parse(String((await client.execute("SELECT body FROM finance_blobs WHERE key = 'balance:2026-12-02'")).rows[0].body));
    assert.equal(dec2.cashCents, card(view.body, "cash").valueCents);
    assert.equal(String((await client.execute("SELECT body FROM finance_blobs WHERE key = 'balance:2026-12-01'")).rows[0].body), dec1);
  } finally {
    await fake.stop();
  }
});

test("balance series: live figure ends the line, asOf hides later days, a sparse range borrows the last day before it", () => {
  const history = [
    { date: "2026-10-01", netWorthCents: -500, cashCents: 100, debtCents: 600 },
    { date: "2026-11-30", netWorthCents: 1000, cashCents: 300, debtCents: 400 },
    { date: "2026-12-01", netWorthCents: 1100, cashCents: 350, debtCents: 300 },
  ];
  const live = { date: "2026-12-01", netWorthCents: 1201, cashCents: 351, debtCents: 299 };
  const week = balanceSeries(history, "debt", "2026-12-01", "1W", live);
  assert.deepEqual(week.points.map((point) => [point.date, point.cents]), [["2026-11-30", 400], ["2026-12-01", 299]]);
  assert.equal(week.change.deltaCents, -101);
  assert.equal(week.change.tone, "good", "less debt is good");
  // A YTD range on a ledger whose earlier day is outside the range still has a start.
  const sparse = balanceSeries([history[0], { date: "2026-12-01", netWorthCents: 1, cashCents: 1, debtCents: 0 }], "netWorth", "2026-12-01", "1W", null);
  assert.deepEqual(sparse.points.map((point) => point.date), ["2026-10-01", "2026-12-01"]);
  // An asOf in the past never shows a later snapshot: one day left is no line yet.
  const past = balanceSeries(history, "cash", "2026-11-15", "All", live);
  assert.deepEqual(past.points, []);
  assert.equal(past.history, false);
  assert.equal(past.historyStart, "2026-10-01");
});

const LEDGER = [
  { id: "t1", payee: "Sample market", date: "2026-09-30", type: "expense", category: "groceries", amountCents: -1001 },
  { id: "t2", payee: "Sample market", date: "2026-10-01", type: "expense", category: "groceries", amountCents: -2002 },
  { id: "t3", payee: "Sample pay", date: "2026-10-15", type: "income", category: null, amountCents: 100_000 },
  { id: "t4", payee: "Sample cafe", date: "2026-10-31", type: "expense", category: "dining-out", amountCents: -333 },
  { id: "t5", payee: "Sample refund", date: "2026-11-01", type: "refund", category: "dining-out", amountCents: 100 },
  { id: "t6", payee: "Sample cafe", date: "2026-11-02", type: "expense", category: "dining-out", amountCents: -1234 },
  { id: "t7", payee: "Sample move", date: "2026-11-02", type: "transfer", category: null, amountCents: -50_000 },
  { id: "t8", payee: "Sample pay", date: "2026-11-15", type: "income", category: null, amountCents: 120_001 },
  { id: "t9", payee: "Sample hidden", date: "2026-11-03", type: "expense", category: "fun", amountCents: -9999 },
];
const CATEGORIES = [{ slug: "fun", hidden: true }];

test("spent this month: this month's running total per day, with last month's whole month behind it, cents kept exact", () => {
  const spent = flowSeries(LEDGER, "spent", "2026-11-03", "1W", CATEGORIES);
  assert.equal(spent.valueCents, 1234 - 100, "refund nets out, transfer and hidden bucket stay out");
  assert.deepEqual(
    spent.points.map((point) => [point.date, point.cents]),
    [
      ["2026-11-01", -100],
      ["2026-11-02", 1134],
      ["2026-11-03", 1134],
    ],
  );
  // Last month, every day of it, as its own running total.
  assert.equal(spent.compare.length, 31);
  assert.deepEqual(spent.compare[0], { date: "2026-10-01", cents: 2002, label: "Oct 1" });
  assert.deepEqual(spent.compare[30], { date: "2026-10-31", cents: 2335, label: "Oct 31" });
  // Through Nov 3 vs Oct 1–3: 1134 against 2002, so spending is down, which is good.
  assert.equal(spent.change.deltaCents, 1134 - 2002);
  assert.equal(spent.change.tone, "good");
  assert.equal(spent.change.versus, "Oct 1–3");
});

test("the period pill never changes spent or income, and nothing before the first record is drawn", () => {
  const ytd = flowSeries(LEDGER, "spent", "2026-11-20", "YTD", CATEGORIES);
  for (const range of ["1W", "1M", "1Y", "All"]) assert.deepEqual(flowSeries(LEDGER, "spent", "2026-11-20", range, CATEGORIES), ytd);
  assert.equal(ytd.points.length, 20);
  assert.equal(ytd.points[19].cents, 1134);
  const income = flowSeries(LEDGER, "income", "2026-11-20", "All", CATEGORIES);
  assert.equal(income.valueCents, 120_001);
  assert.equal(income.compare[13].cents, 0, "Oct 14, before October's paycheck");
  assert.equal(income.compare[14].cents, 100_000);
  assert.equal(income.change.tone, "good");
  // Before October's paycheck (Oct 1–14), last month had no income: no percent, and up is good.
  const early = flowSeries(LEDGER, "income", "2026-11-14", "1M", CATEGORIES);
  assert.equal(early.valueCents, 0);
  assert.equal(early.change.text, "$0.00");
  assert.equal(early.change.tone, "flat");
  // Records that begin on Sep 30: September's line starts there, not on Sep 1.
  const sept = flowSeries(LEDGER, "spent", "2026-10-02", "1M", CATEGORIES);
  assert.deepEqual(sept.compare, []);
  assert.deepEqual(sept.points.map((point) => point.date), ["2026-10-01", "2026-10-02"]);
  // Last month has no transactions (August): no change line and no comparison line.
  const aug = flowSeries(LEDGER, "spent", "2026-09-30", "1M", CATEGORIES);
  assert.equal(aug.change, null);
  assert.deepEqual(aug.compare, []);
  assert.deepEqual(aug.points, [], "one recorded day is no line yet");
  // On the 1st, this month is one point, and last month's line still draws behind it.
  const first = flowSeries(LEDGER, "spent", "2026-11-01", "1M", CATEGORIES);
  assert.deepEqual(first.points.map((point) => point.date), ["2026-11-01"]);
  assert.equal(first.compare.length, 31);
  assert.equal(first.history, true);
  assert.equal(cardView({ key: "spent", valueCents: first.valueCents, source: "transactions", points: first.points, compare: first.compare, change: first.change, historyStart: first.historyStart }, true).chart, true);
  // Day 31 against a 30-day month compares with the whole of last month.
  assert.equal(flowSeries(LEDGER, "spent", "2026-12-31", "1M", CATEGORIES).change.versus, "Nov 1–30");
});

test("months with no transactions draw no comparison, never a recorded $0", () => {
  const ledger = [
    { id: "g1", payee: "Sample shop", date: "2025-01-06", type: "expense", category: "shopping", amountCents: -500 },
    { id: "g2", payee: "Sample shop", date: "2026-10-04", type: "expense", category: "shopping", amountCents: -700 },
    { id: "g3", payee: "Sample shop", date: "2026-11-03", type: "expense", category: "shopping", amountCents: -900 },
  ];
  const nov = flowSeries(ledger, "spent", "2026-11-20", "All", []);
  assert.equal(nov.compare.length, 31);
  assert.equal(nov.change.versus, "Oct 1–20");
  // Only an old month and this one: Dec 2026 against an empty November shows no change line and no comparison.
  const sparse = flowSeries(ledger.slice(0, 1).concat([{ id: "g4", payee: "Sample shop", date: "2026-12-02", type: "expense", category: "shopping", amountCents: -100 }]), "spent", "2026-12-05", "1M", []);
  assert.equal(sparse.change, null);
  assert.deepEqual(sparse.compare, []);
  assert.deepEqual(sparse.points.map((point) => point.date), ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05"]);
});

test("period pills: a period that draws the same line as All is left out, and All is marked in its place", () => {
  // History since Dec 1, today Dec 16: 1M (from Nov 17), YTD and 1Y would all draw Dec 1 onward, the same as All.
  assert.deepEqual(visibleRanges("2026-12-16", "2026-12-01"), ["1W", "All"]);
  // A period starting on the first recorded day is the same line too.
  assert.deepEqual(visibleRanges("2026-12-07", "2026-12-01"), ["All"]);
  assert.deepEqual(visibleRanges("2026-12-08", "2026-12-01"), ["1W", "All"]);
  // A long history shows every period; no history lists them all (the pills hide with the chart).
  assert.deepEqual(visibleRanges("2027-06-01", "2025-01-01"), ["1W", "1M", "YTD", "1Y", "All"]);
  assert.deepEqual(visibleRanges("2026-12-16", null), ["1W", "1M", "YTD", "1Y", "All"]);
  // Half a year of history: 1Y would start before it, so it is left out.
  assert.deepEqual(visibleRanges("2027-01-01", "2026-06-01"), ["1W", "1M", "YTD", "All"]);
  assert.equal(shownRange("YTD", ["1W", "All"]), "All");
  assert.equal(shownRange("1W", ["1W", "All"]), "1W");
});

test("chart positions: balance lines by real date, flows by day of the month, undated points evenly", () => {
  // A missing day is a gap in time, not a squeezed line.
  assert.deepEqual(chartXs([{ date: "2026-12-01" }, { date: "2026-12-02" }, { date: "2026-12-05" }]), [0, 0.25, 1]);
  // Across a month boundary and a year boundary.
  assert.deepEqual(chartXs([{ date: "2026-12-31" }, { date: "2027-01-01" }, { date: "2027-01-02" }]), [0, 0.5, 1]);
  // Flows: Dec 16 of a 31-day month sits halfway, and the line stops there.
  assert.deepEqual(chartXs([{ date: "2026-12-01" }, { date: "2026-12-16" }], { flow: true, compare: [{ date: "2026-11-01" }] }), [0, 0.5]);
  // Nov 30 against October (31 days): last month's day 31 is the right edge, so Nov 30 is just short of it.
  assert.deepEqual(chartXs([{ date: "2026-11-01" }, { date: "2026-11-30" }], { flow: true, compare: [{ date: "2026-10-01" }] }), [0, 29 / 30]);
  // February against January: the axis is 31 days wide.
  assert.equal(chartXs([{ date: "2026-02-01" }, { date: "2026-02-28" }], { flow: true, compare: [{ date: "2026-01-01" }] })[1], 27 / 30);
  assert.deepEqual(chartXs([{ date: null }, { date: null }, { date: null }]), [0, 0.5, 1]);
  assert.equal(daysInMonth("2028-02-10"), 29);
});

test("the five cards: values, sources, and the History starts rule", () => {
  const store = installMemoryFinance({});
  const view = store.financeOverview(AS_OF, "", "1M", DEC1_NOON);
  const keys = view.body.metrics.cards.map((item) => item.key);
  assert.deepEqual(keys, ["netWorth", "cash", "debt", "spent", "income"]);
  assert.equal(card(view.body, "spent").valueCents, view.body.month.spentCents, "matches the Spent this month row");
  assert.equal(card(view.body, "netWorth").valueCents, view.body.netWorthCents);
  const cash = card(view.body, "cash");
  const debt = card(view.body, "debt");
  // Cash is part of assets, and assets = net worth + debt.
  assert.ok(card(view.body, "netWorth").valueCents + debt.valueCents >= cash.valueCents);
  // One day of history: number, a note, no line, no change.
  for (const item of [cash, debt]) {
    const shown = cardView(item, false);
    assert.equal(shown.chart, false);
    assert.equal(shown.change, null);
    assert.equal(shown.note, "History starts Dec 1");
  }
  // The seeded preview curve stays preview-only.
  const netWorth = card(view.body, "netWorth");
  assert.equal(netWorth.source, "series");
  assert.equal(cardView(netWorth, false).chart, true);
  assert.equal(cardView(netWorth, true).chart, false);
  assert.equal(cardView(netWorth, true).change, null);
  assert.equal(cardView(netWorth, true).note, "History starts Dec 1");
  assert.equal(historyNote({ valueCents: null }), "Add an account to see this.");
});

test("change lines are colored by direction, not by sign", () => {
  assert.equal(changeTone("netWorth", 1), "good");
  assert.equal(changeTone("netWorth", -1), "bad");
  assert.equal(changeTone("debt", -1), "good");
  assert.equal(changeTone("debt", 1), "bad");
  assert.equal(changeTone("spent", -1), "good");
  assert.equal(changeTone("spent", 1), "bad");
  assert.equal(changeTone("cash", 1), "good");
  assert.equal(changeTone("cash", -1), "neutral", "less cash is often a paid-off card, not an alarm");
  assert.equal(changeTone("income", -1), "neutral");
  assert.equal(changeTone("income", 0), "flat");
  assert.equal(toneClass("good"), "text-gain");
  assert.equal(toneClass("bad"), "text-warn");
  assert.equal(toneClass("neutral"), "text-muted");
  assert.equal(toneClass("flat"), "text-muted");
});

test("change text: amount, then a signed percent against the start, rounded to one decimal", () => {
  assert.equal(changeText(100_000, 103_200), "+$32.00 (+3.2%)");
  assert.equal(changeText(100_000, 96_000), "−$40.00 (−4.0%)");
  assert.equal(changeText(100_000, 100_000), "$0.00 (0.0%)");
  // Rounding is to the nearest tenth, and a move too small to show is unsigned.
  assert.equal(changeText(100_000, 100_049), "+$0.49 (0.0%)");
  assert.equal(changeText(100_000, 100_050), "+$0.50 (+0.1%)");
  assert.equal(changeText(300_000, 302_999), "+$29.99 (+1.0%)");
  // Negative values: the percent is against the size of the start, so paying down a negative balance reads as a gain.
  assert.equal(changeText(-13_160_000, -12_919_164), "+$2,408.36 (+1.8%)");
  assert.equal(changeText(-1_000_000, -1_100_000), "−$1,000.00 (−10.0%)");
  // A zero start has no percent: the amount only. So do a flipped sign and a start under a tenth of the end.
  assert.equal(changeText(0, 500), "+$5.00");
  assert.equal(changeText(0, 0), "$0.00");
  assert.equal(changeText(500, -100), "−$6.00");
  assert.equal(changeText(100, 2000), "+$19.00");
  // Flows only drop the percent for a zero start (or when asked), so a small start still compares.
  assert.equal(changeText(0, 2000), "+$20.00");
  assert.equal(changeText(5000, 2000, { percent: false }), "−$30.00");
  // A tiny base never makes a huge percent: $1.00 to $500 is the amount only.
  assert.equal(changeText(100, 50_000), "+$499.00");
  // The 10% rule already keeps the percent under 999%; the cap is a second guard.
  assert.equal(changeText(10_000, 108_000), "+$980.00");
  assert.equal(changeText(10_000, 18_000), "+$80.00 (+80.0%)");
});

test("balance cards label their period, and a start that was not recorded says where the line begins", () => {
  const rows = (dates, field = "netWorthCents") => dates.map((date, index) => ({ date, netWorthCents: 0, cashCents: 0, debtCents: 0, [field]: 100_000 + index * 1000 }));
  // Recorded on the first day of the 7-day period: plain "past week", percent included.
  const full = balanceSeries(rows(["2026-11-24", "2026-11-27", "2026-11-30"]), "netWorth", "2026-11-30", "1W");
  assert.equal(full.change.label, "past week");
  assert.equal(full.change.text, "+$20.00 (+2.0%)");
  // History starts mid-period (Nov 27): the percent runs from that first recorded day and says so.
  const mid = balanceSeries(rows(["2026-11-27", "2026-11-30"]), "netWorth", "2026-11-30", "1W");
  assert.equal(mid.change.label, "since Nov 27");
  assert.equal(mid.change.text, "+$10.00 (+1.0%)");
  // A gap on the period's first day is not filled in either.
  const gap = balanceSeries(rows(["2026-11-02", "2026-11-30"]), "netWorth", "2026-11-30", "1M");
  assert.equal(gap.change.label, "since Nov 2");
  // YTD was never imported: it starts at the first recorded day. All always names its start.
  const ytd = balanceSeries(rows(["2026-12-02", "2026-12-09"]), "netWorth", "2026-12-09", "YTD");
  assert.equal(ytd.change.label, "since Dec 2");
  const all = balanceSeries(rows(["2026-11-01", "2026-12-09"]), "netWorth", "2026-12-09", "All");
  assert.equal(all.change.label, "since Nov 1");
  // One recorded day is no change line at all.
  assert.equal(balanceSeries(rows(["2026-12-09"]), "netWorth", "2026-12-09", "1M").change, null);
  // A zero start shows the amount only.
  const zero = balanceSeries([{ date: "2026-11-24", netWorthCents: 0, cashCents: 0, debtCents: 0 }, { date: "2026-11-30", netWorthCents: 1000, cashCents: 500, debtCents: 0 }], "cash", "2026-11-30", "1W");
  assert.equal(zero.change.text, "+$5.00");
  assert.equal(zero.change.label, "past week");
});

test("debt keeps its real sign; the color follows whether the move was good", () => {
  const history = [
    { date: "2026-11-24", netWorthCents: 0, cashCents: 0, debtCents: 200_000 },
    { date: "2026-11-30", netWorthCents: 0, cashCents: 0, debtCents: 190_000 },
  ];
  const paid = balanceSeries(history, "debt", "2026-11-30", "1W");
  assert.equal(paid.change.text, "−$100.00 (−5.0%)", "debt went down, so the sign is minus");
  assert.equal(paid.change.tone, "good");
  const grew = balanceSeries([history[1], history[0]].map((row, index) => ({ ...row, date: history[index].date })), "debt", "2026-11-30", "1W");
  assert.equal(grew.change.text, "+$100.00 (+5.3%)");
  assert.equal(grew.change.tone, "bad", "more debt is the wrong way");
  assert.equal(toneClass(paid.change.tone), "text-gain");
  assert.equal(toneClass(grew.change.tone), "text-warn");
});

test("spent and income compare this month so far with last month through the same day, labeled, never against a missing start", () => {
  const spent = flowSeries(LEDGER, "spent", "2026-11-03", "1W", CATEGORIES);
  assert.equal(spent.change.text, "−$8.68 (−43.4%)");
  assert.equal(spent.change.label, "vs. Oct 1–3");
  // Last month has no income yet through Nov 14: amount only, flat.
  assert.equal(flowSeries(LEDGER, "income", "2026-11-14", "1M", CATEGORIES).change.text, "$0.00");
  // The pill does not move this comparison.
  assert.equal(flowSeries(LEDGER, "spent", "2026-11-03", "All", CATEGORIES).change.text, spent.change.text);
  // Records that begin on Oct 15 are compared from Oct 15, named, with no percent.
  const late = [
    { id: "l1", payee: "Sample shop", date: "2026-10-15", type: "expense", category: "shopping", amountCents: -1000 },
    { id: "l2", payee: "Sample shop", date: "2026-11-03", type: "expense", category: "shopping", amountCents: -4000 },
  ];
  const partial = flowSeries(late, "spent", "2026-11-20", "1M", []);
  assert.equal(partial.change.label, "vs. Oct 15–20");
  assert.equal(partial.change.text, "+$30.00");
  // Records that begin after the comparison window have nothing to compare.
  assert.equal(flowSeries(late, "spent", "2026-11-10", "1M", []).change, null);
});

test("script-driven chart motion uses the shared easing curve", () => {
  const ease = easingFor(MOTION.easeStandard);
  assert.equal(ease(0), 0);
  assert.equal(ease(1), 1);
  assert.ok(ease(0.25) > 0.25 && ease(0.5) > 0.5, "the standard curve starts fast");
  assert.ok(ease(0.6) > ease(0.5), "and never goes backwards");
  assert.equal(easingFor("nonsense")(0.3), 0.3);
});

test("flow comparison windows: month ends, the year boundary, and a one-day window", () => {
  const ledger = (rows) => rows.map(([date, cents], index) => ({ id: `w${index}`, payee: "Sample shop", date, type: "expense", category: "shopping", amountCents: -cents }));
  // Mar 31 against February: through is capped at Feb 28 (2026 is not a leap year).
  const mar = flowSeries(ledger([["2026-02-01", 1000], ["2026-02-28", 1000], ["2026-03-10", 3000]]), "spent", "2026-03-31", "1M", []);
  assert.equal(mar.change.versus, "Feb 1–28");
  assert.equal(mar.change.text, "+$10.00 (+50.0%)");
  // January against December of the year before.
  const jan = flowSeries(ledger([["2025-12-01", 2000], ["2025-12-31", 2000], ["2026-01-15", 1000]]), "spent", "2026-01-20", "1M", []);
  assert.equal(jan.change.versus, "Dec 1–20");
  assert.equal(jan.change.text, "−$10.00 (−50.0%)");
  // Records that begin on the last day of the window: one day, named once.
  const one = flowSeries(ledger([["2026-10-20", 1000], ["2026-11-20", 3000]]), "spent", "2026-11-20", "1M", []);
  assert.equal(one.change.label, "vs. Oct 20");
  assert.equal(one.change.text, "+$20.00");
  // A tiny base and a huge jump show the amount only.
  const tiny = flowSeries(ledger([["2026-10-01", 100], ["2026-11-02", 50_000]]), "spent", "2026-11-20", "1M", []);
  assert.equal(tiny.change.text, "+$499.00");
});
