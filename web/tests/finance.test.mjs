import assert from "node:assert/strict";
import test from "node:test";
import { createStore } from "../lib/sessions.mjs";
import { capsForWeek, categoriesSnapshot, categoryView, chartAxis, chartFor, createTransaction, daysLeft, ENVELOPE_CENTS, hasNetWorthHistory, incomeSpent, installMemoryFinance, monthProgress, monthlyBudgetCents, overview, parseCaps, parseMonthlyBudgets, patchTransaction, periodChange, PLAN_CENTS, resetLedger, resolvedMonthlyCents, seedSnapshots, SEED_CATEGORIES, SEED_TRANSACTIONS, simulateLedgerRefresh, transactionsForWeek, weekStart } from "../lib/finance.mjs";
import { showMonthBudget, showNetWorthChart } from "../lib/live-pages.mjs";

const NOW = Date.parse("2026-11-10T15:00:00-05:00");

test("Detroit weeks, caps, month, and chart ranges come from the seed", () => {
  assert.equal(weekStart("2026-11-10"), "2026-11-09");
  assert.equal(daysLeft("2026-11-09", "2026-11-09"), 7);
  assert.equal(daysLeft("2026-11-10", "2026-11-09"), 6);
  assert.equal(daysLeft("2026-11-15", "2026-11-09"), 1);
  assert.equal(daysLeft("2026-11-10", "2026-10-26"), null);

  const current = capsForWeek(SEED_TRANSACTIONS, "2026-11-09");
  const dining = current.find((cap) => cap.slug === "dining-out");
  const groceries = current.find((cap) => cap.slug === "groceries");
  const transport = current.find((cap) => cap.slug === "transport");
  const subs = current.find((cap) => cap.slug === "subscriptions");
  const utilities = current.find((cap) => cap.slug === "utilities");
  assert.equal(dining.spentCents, 9200);
  assert.equal(dining.state, "over");
  assert.equal(dining.fill, 100);
  assert.equal(dining.status, "$12 over");
  assert.equal(groceries.percent, 90);
  assert.equal(groceries.state, "near");
  assert.equal(transport.spentCents, 4718);
  assert.equal(transport.percent, 79);
  assert.equal(subs.percent, 85);
  assert.equal(subs.state, "under");
  assert.equal(subs.tone, "category");
  assert.equal(utilities.state, "none");
  assert.equal(utilities.status, "No estimate");
  assert.equal(current.reduce((sum, cap) => sum + cap.spentCents, 0), 37603);

  const earlier = capsForWeek(SEED_TRANSACTIONS, "2026-11-02");
  assert.equal(earlier.find((cap) => cap.slug === "dining-out").spentCents, 15600);
  assert.equal(earlier.find((cap) => cap.slug === "groceries").spentCents, 20400);
  assert.equal(earlier.find((cap) => cap.slug === "utilities").spentCents, 4820);
  assert.equal(capsForWeek(SEED_TRANSACTIONS, "2026-10-26").every((cap) => cap.spentCents === 0), true);

  const month = monthProgress(SEED_TRANSACTIONS, "2026-11-10");
  assert.equal(month.spentCents, 112600);
  assert.equal(month.percent, 27);
  assert.equal(month.day, 10);
  assert.equal(month.days, 30);

  const view = overview(SEED_TRANSACTIONS, NOW, "", "YTD");
  assert.equal(view.status, 200);
  assert.equal(view.body.label, "This week · Nov 9–15");
  assert.equal(view.body.daysLeft, 6);
  assert.equal(view.body.netWorthCents, 1847236);
  assert.equal(view.body.chart.points[0], 1606400);
  assert.equal(view.body.chart.points.at(-1), 1847236);
  assert.equal(view.body.chart.caption, periodChange(1606400, 1847236).text);
  assert.equal(view.body.chart.changeTone, "up");
  assert.equal(view.body.chart.axis.zero, null);
  assert.equal(view.body.recent[0].payee, "Payroll (example)");
  assert.equal(view.body.recent[0].type, "income");
  assert.equal(view.body.recent.find((row) => row.payee === "Northside Market").category, "groceries");
  const diningView = categoryView(SEED_TRANSACTIONS, NOW, "2026-11-09", "dining-out");
  assert.equal(diningView.body.rows.length, 5);
  assert.equal(diningView.body.rows.reduce((sum, row) => sum - row.amountCents, 0), 9200);

  const ranges = ["1W", "1M", "YTD", "1Y", "All"].map((range) => chartFor(SEED_TRANSACTIONS, "2026-11-10", range).points.join(","));
  assert.equal(new Set(ranges).size, 5);
  const week = chartFor(SEED_TRANSACTIONS, "2026-11-10", "1W");
  assert.equal(week.kind, "net-worth");
  assert.deepEqual(week.points, [-12941000, -12936000, -12930000, -12924000, -12919164]);
  const oneMonth = chartFor(SEED_TRANSACTIONS, "2026-11-10", "1M");
  assert.deepEqual(oneMonth.points, [-12985000, -12978000, -12962000, -12954000, -12941000, -12933000, -12919164]);
  const stored = { points: [1_718_826, 1_847_236], netWorthCents: 1_847_236 };
  const storedWeek = chartFor(SEED_TRANSACTIONS, "2026-11-10", "1W", stored);
  assert.equal(storedWeek.kind, "weekly");
  assert.deepEqual(storedWeek.points, [38543]);
  const storedMonth = chartFor(SEED_TRANSACTIONS, "2026-11-10", "1M", stored);
  assert.deepEqual(storedMonth.points, [74057, 38543]);
  assert.equal(monthlyBudgetCents(8000), 34667);
  assert.equal(monthlyBudgetCents(12000), 52000);
  assert.equal(monthlyBudgetCents(6000), 26000);
  assert.equal(monthlyBudgetCents(5500), 23833);
  assert.equal(monthlyBudgetCents(7500), 32500);
  assert.equal(monthlyBudgetCents(0), null);
  assert.equal(resolvedMonthlyCents(SEED_CATEGORIES.find((item) => item.slug === "utilities")).cents, null);
  assert.equal(resolvedMonthlyCents(SEED_CATEGORIES.find((item) => item.slug === "school")).cents, null);
  assert.equal(resolvedMonthlyCents({ slug: "dining-out", monthlyCapCents: null, weeklyCapCents: 8000 }).cents, 34667);
  const monthCategories = categoriesSnapshot(SEED_TRANSACTIONS, NOW, "month");
  assert.equal(monthCategories.spentCents, 112600);
  assert.equal(monthCategories.budgetCents, 143000);
  assert.equal(monthCategories.estimates, true);
  assert.match(monthCategories.budgetLabel, /estimates/);
  assert.equal(monthCategories.aside, "Day 10 of 30");
  const diningMonth = monthCategories.categories.find((cap) => cap.slug === "dining-out");
  const groceriesMonth = monthCategories.categories.find((cap) => cap.slug === "groceries");
  const transportMonth = monthCategories.categories.find((cap) => cap.slug === "transport");
  const subsMonth = monthCategories.categories.find((cap) => cap.slug === "subscriptions");
  const shoppingMonth = monthCategories.categories.find((cap) => cap.slug === "shopping");
  const utilitiesMonth = monthCategories.categories.find((cap) => cap.slug === "utilities");
  const uncategorized = monthCategories.categories.find((cap) => cap.slug === "uncategorized");
  assert.equal(diningMonth.spentCents, 24800);
  assert.equal(diningMonth.capCents, 34667);
  assert.equal(diningMonth.percent, 72);
  assert.equal(diningMonth.status, "$98.67 left");
  assert.equal(diningMonth.estimate, true);
  assert.equal(groceriesMonth.spentCents, 31200);
  assert.equal(groceriesMonth.capCents, 26000);
  assert.equal(groceriesMonth.percent, 120);
  assert.equal(groceriesMonth.state, "over");
  assert.equal(groceriesMonth.fill, 100);
  assert.equal(groceriesMonth.status, "$52 over");
  assert.equal(groceriesMonth.estimate, true);
  assert.equal(transportMonth.spentCents, 14118);
  assert.equal(transportMonth.percent, 54);
  assert.equal(subsMonth.spentCents, 4675);
  assert.equal(subsMonth.percent, 20);
  assert.equal(shoppingMonth.spentCents, 7800);
  assert.equal(shoppingMonth.percent, 24);
  assert.equal(utilitiesMonth.capCents, null);
  assert.equal(utilitiesMonth.spentCents, 11230);
  assert.equal(uncategorized.spentCents, 18777);
  const november = categoryView(SEED_TRANSACTIONS, NOW, "2026-11-09", "dining-out", undefined, undefined, "month");
  assert.equal(november.body.rows.length, 10);
  assert.equal(november.body.rows.reduce((sum, row) => sum - row.amountCents, 0), 24800);
  assert.equal(november.body.rows[0].payee, "Joe's Pizza");
  assert.equal(november.body.rows[4].payee, "Cafe Norte (example)");
  assert.equal(november.body.rows.at(-1).payee, "Riverside Cafe");
  const weekCategories = categoriesSnapshot(SEED_TRANSACTIONS, Date.parse("2026-11-11T13:30:00.000Z"), "week");
  // The week total counts everything spent (uncapped buckets and the $9.40 uncategorized row included);
  // only capped buckets count against the caps (FO, Dec 2).
  assert.equal(weekCategories.spentCents, 38543);
  assert.equal(weekCategories.cappedSpentCents, 31193);
  assert.equal(weekCategories.budgetLabel, "spent · $311.93 of $390 caps");
  assert.equal(weekCategories.aside, "5 days left");
  assert.equal(weekCategories.categories.find((cap) => cap.slug === "uncategorized")?.spentCents, 940);
  const all = chartFor(SEED_TRANSACTIONS, "2026-11-10", "All");
  assert.equal(all.kind, "net-worth");
  assert.equal(all.points[0], 2240000);
  assert.equal(all.points.at(-1), -12919164);
  assert.equal(all.points.includes(0), false);
  const year = chartFor(SEED_TRANSACTIONS, "2026-11-10", "1Y");
  assert.equal(year.points[0], -13340000);
  assert.equal(year.points.includes(0), false);
  assert.notEqual(year.points.join(","), all.points.join(","));

  const empty = overview(SEED_TRANSACTIONS, NOW, "2026-10-19", "YTD");
  assert.equal(empty.body.label, "Oct 19–25");
  assert.equal(empty.body.empty, true);
  assert.equal(empty.body.daysLeft, null);
  assert.equal(empty.body.netWorthCents, 1847236);
  assert.equal(empty.body.caps.every((cap) => cap.spentCents === 0), true);
});

test("a weekly envelope is not a monthly plan", () => {
  const blank = SEED_CATEGORIES.map((item) => ({ ...item, weeklyCapCents: null, monthlyCapCents: null }));
  const month = monthProgress(SEED_TRANSACTIONS, "2026-11-10", ENVELOPE_CENTS, blank);
  assert.equal(month.spentCents, 112600);
  assert.equal(month.planCents, null);
  assert.equal(month.percent, null);
  assert.equal(month.saved, false);
  const fromCategories = monthProgress(SEED_TRANSACTIONS, "2026-11-10", ENVELOPE_CENTS, SEED_CATEGORIES);
  assert.equal(fromCategories.planCents, 143000);
  assert.notEqual(fromCategories.planCents, ENVELOPE_CENTS);
  assert.notEqual(fromCategories.planCents, PLAN_CENTS);
  const view = overview(SEED_TRANSACTIONS, NOW, "", "YTD", undefined, { planCents: ENVELOPE_CENTS, categories: blank });
  assert.equal(view.body.month.planCents, null);
  assert.equal(view.body.month.spentCents, 112600);
});

test("production renders spent only even when monthly caps and a plan are stored", () => {
  const categories = SEED_CATEGORIES.map((item) => ({
    ...item,
    monthlyCapCents: item.slug === "utilities" || item.slug === "school" ? null : 17934,
  }));
  const storedPlan = ENVELOPE_CENTS;
  const env = { VERCEL_ENV: "production" };
  const month = monthProgress(SEED_TRANSACTIONS, "2026-11-10", storedPlan, categories, env);
  assert.equal(month.spentCents, 112600);
  assert.equal(month.planCents, null);
  assert.equal(month.percent, null);
  assert.equal(month.day, 10);
  assert.equal(month.days, 30);
  assert.match(month.label, /–/);
  assert.equal(showMonthBudget(true, month), false);
  assert.equal(showMonthBudget(true, { planCents: 143470, percent: 74 }), false);
  const saved = monthProgress(SEED_TRANSACTIONS, "2026-11-10", storedPlan, categories, env, true);
  assert.equal(saved.planCents, 17934 * 8);
  assert.equal(saved.saved, true);
  assert.equal(showMonthBudget(true, saved), true);
  const utilities = resolvedMonthlyCents(categories.find((item) => item.slug === "utilities"));
  const school = resolvedMonthlyCents(categories.find((item) => item.slug === "school"));
  assert.equal(utilities.cents, null);
  assert.equal(school.cents, null);
  const view = overview(SEED_TRANSACTIONS, NOW, "", "YTD", undefined, { planCents: storedPlan, categories, env });
  assert.equal(view.body.month.planCents, null);
  assert.equal(view.body.month.percent, null);
  assert.equal(view.body.month.spentCents, 112600);
  const preview = monthProgress(SEED_TRANSACTIONS, "2026-11-10", storedPlan, categories, {});
  assert.equal(preview.planCents, 17934 * 8);
  assert.equal(showMonthBudget(false, preview), true);
});

test("the month total sums every category cap, not only the first screen", () => {
  const open = new Set(["utilities", "school"]);
  const categories = SEED_CATEGORIES.map((item) => ({
    ...item,
    weeklyCapCents: open.has(item.slug) ? null : 5000,
    monthlyCapCents: open.has(item.slug) ? null : 10000 + item.sort * 100,
  }));
  const caps = Object.fromEntries(categories.filter((item) => Number.isInteger(item.weeklyCapCents)).map((item) => [item.slug, item.weeklyCapCents]));
  const snapshot = categoriesSnapshot([], NOW, "month", caps, categories, false);
  const rows = snapshot.categories.filter((item) => item.slug !== "uncategorized");
  assert.equal(rows.length, 10);
  assert.deepEqual(
    rows.map((item) => item.slug),
    ["dining-out", "groceries", "transport", "subscriptions", "shopping", "utilities", "health-fitness", "fun", "school", "other"],
  );
  const expected = rows.reduce((sum, item) => sum + (Number.isInteger(item.capCents) ? item.capCents : 0), 0);
  assert.equal(snapshot.budgetCents, expected);
  const firstScreen = rows.filter((item) => ["dining-out", "groceries", "transport", "subscriptions", "shopping"].includes(item.slug));
  const partial = firstScreen.reduce((sum, item) => sum + item.capCents, 0);
  assert.ok(snapshot.budgetCents > partial);
  assert.equal(rows.filter((item) => Number.isInteger(item.capCents)).length, 8);
  assert.equal(rows.find((item) => item.slug === "utilities").capCents, null);
  assert.equal(rows.find((item) => item.slug === "utilities").status, "No estimate");
  assert.equal(rows.find((item) => item.slug === "school").capCents, null);
  assert.equal(rows.find((item) => item.slug === "school").status, "No estimate");
  for (const slug of ["health-fitness", "fun", "other"]) {
    const row = rows.find((item) => item.slug === slug);
    const stored = categories.find((item) => item.slug === slug);
    assert.equal(row.estimate, true);
    assert.equal(row.capCents, stored.monthlyCapCents);
  }
  const parsed = parseMonthlyBudgets(
    Object.fromEntries(categories.map((item) => [item.slug, item.monthlyCapCents])),
    categories,
  );
  assert.equal(parsed.ok, true);
  assert.equal(Object.keys(parsed.budgets).length, categories.length);
  assert.match(snapshot.budgetLabel, /budgeted · estimates/);
});

test("moving budget keeps the $390 total and rejects an over-move", async () => {
  const moved = parseCaps({
    "dining-out": 9000,
    groceries: 11000,
    transport: 6000,
    subscriptions: 5500,
    shopping: 7500,
    utilities: 0,
  });
  assert.equal(moved.ok, true);
  assert.equal(Object.values(moved.caps).reduce((sum, value) => sum + value, 0), ENVELOPE_CENTS);
  const over = parseCaps({
    "dining-out": 10000,
    groceries: 12000,
    transport: 6000,
    subscriptions: 5500,
    shopping: 7500,
    utilities: 0,
  });
  assert.equal(over.ok, false);
  assert.equal(over.field, "dining-out");
  assert.equal(over.detail, "That total has to stay $390.");
  assert.equal(parseCaps({ "dining-out": -1, groceries: 12000, transport: 6000, subscriptions: 5500, shopping: 7500, utilities: 0 }).detail, "Can’t be negative.");
  assert.equal(parseCaps({ "dining-out": 80.5, groceries: 12000, transport: 6000, subscriptions: 5500, shopping: 7500, utilities: 0 }).detail, "Enter an amount.");
  const cleared = parseCaps({
    "dining-out": 0,
    groceries: 20000,
    transport: 6000,
    subscriptions: 5500,
    shopping: 7500,
    utilities: 0,
  });
  assert.equal(cleared.ok, true);
  assert.equal(cleared.caps["dining-out"], 0);

  const store = installMemoryFinance(createStore());
  const saved = await store.financeSaveCaps({
    caps: { "dining-out": 9000, groceries: 11000, transport: 6000, subscriptions: 5500, shopping: 7500, utilities: 0 },
  }, "cap-1");
  assert.equal(saved.status, 200);
  const again = await store.financeSaveCaps({ caps: { "dining-out": 1 } }, "cap-1");
  assert.equal(again.body.caps["dining-out"], 9000);
  const view = await store.financeOverview(NOW, "2026-11-09", "YTD");
  assert.equal(view.body.caps.find((cap) => cap.slug === "dining-out").capCents, 9000);
  assert.equal(view.body.caps.find((cap) => cap.slug === "dining-out").status, "$2 over");
  const rejected = await store.financeSaveCaps({
    caps: { "dining-out": "nope", groceries: 12000, transport: 6000, subscriptions: 5500, shopping: 7500, utilities: 0 },
  }, "cap-bad");
  assert.equal(rejected.status, 400);
  assert.equal(rejected.body.field, "dining-out");
  assert.equal(view.body.caps.find((cap) => cap.slug === "dining-out").capCents, 9000);
});

test("transactions add, recategorize, transfer, income, and refund through the store", async () => {
  const dining = () => capsForWeek(SEED_TRANSACTIONS, "2026-11-09").find((cap) => cap.slug === "dining-out").spentCents;
  const before = dining();
  const blank = createTransaction([], { payee: "  ", amountCents: 100, date: "2026-11-10", type: "expense" }, NOW, 1);
  assert.equal(blank.status, 400);
  assert.equal(blank.body.field, "payee");
  const uncategorized = createTransaction(SEED_TRANSACTIONS, { payee: "Corner cafe", amountCents: 1250, date: "2026-11-10", type: "expense", category: null }, NOW, 1);
  assert.equal(uncategorized.status, 201);
  assert.equal(uncategorized.body.uncategorized, true);
  assert.equal(capsForWeek(uncategorized.rows, "2026-11-09").find((cap) => cap.slug === "dining-out").spentCents, before);
  const listed = transactionsForWeek(uncategorized.rows, NOW, "2026-11-09");
  assert.equal(listed.body.rows.some((row) => row.payee === "Corner cafe"), true);
  assert.equal(transactionsForWeek(SEED_TRANSACTIONS, NOW, "2026-11-16").status, 400);

  const income = createTransaction(SEED_TRANSACTIONS, { payee: "Side gig", amountCents: -5000, date: "2026-11-10", type: "income", category: "dining-out" }, NOW, 2);
  assert.equal(income.body.amountCents, 5000);
  assert.equal(income.body.category, null);
  assert.equal(capsForWeek(income.rows, "2026-11-09").find((cap) => cap.slug === "dining-out").spentCents, before);

  const refund = createTransaction(SEED_TRANSACTIONS, { payee: "Mug return", amountCents: 400, date: "2026-11-10", type: "refund", category: "dining-out" }, NOW, 3);
  assert.equal(capsForWeek(refund.rows, "2026-11-09").find((cap) => cap.slug === "dining-out").spentCents, before - 400);

  const moved = patchTransaction(SEED_TRANSACTIONS, "fin-pizza", { type: "expense", category: "groceries" }, NOW);
  assert.equal(moved.status, 200);
  assert.equal(moved.body.category, "groceries");
  assert.equal(moved.rows.find((row) => row.id === "fin-pizza").category, "groceries");
  const groceriesBefore = capsForWeek(SEED_TRANSACTIONS, "2026-11-09").find((cap) => cap.slug === "groceries").spentCents;
  assert.equal(capsForWeek(moved.rows, "2026-11-09").find((cap) => cap.slug === "dining-out").spentCents, before - 3240);
  assert.equal(capsForWeek(moved.rows, "2026-11-09").find((cap) => cap.slug === "groceries").spentCents, groceriesBefore + 3240);

  const transfer = patchTransaction(SEED_TRANSACTIONS, "fin-vendor", { type: "transfer" }, NOW);
  assert.equal(transfer.body.type, "transfer");
  assert.equal(transfer.body.category, null);
  const shell = patchTransaction(SEED_TRANSACTIONS, "fin-shell", { type: "expense", category: "shopping", amountCents: 2218 }, NOW);
  assert.equal(shell.body.corrected, true);
  assert.equal(shell.body.category, "shopping");
  assert.equal(shell.rows.find((row) => row.id === "fin-shell").category, "transport");
  assert.equal(shell.rows.find((row) => row.id === "fin-shell").correction.category, "shopping");

  const store = installMemoryFinance(createStore());
  const created = await store.financeCreateTransaction({ payee: "Corner cafe", amountCents: 1250, date: "2026-11-10", type: "expense" }, NOW, "create-1");
  assert.equal(created.status, 201);
  const replay = await store.financeCreateTransaction({ payee: "Other", amountCents: 900, date: "2026-11-10", type: "expense" }, NOW, "create-1");
  assert.equal(replay.body.id, created.body.id);
  const week = await store.financeTransactions(NOW, "2026-11-09");
  assert.equal(week.body.rows.filter((row) => row.payee === "Corner cafe").length, 1);
  const failed = await store.financeCreateTransaction({ payee: "", amountCents: 100, date: "2026-11-10", type: "expense" }, NOW, "create-bad");
  assert.equal(failed.status, 400);
  assert.equal((await store.financeTransactions(NOW, "2026-11-09")).body.rows.filter((row) => row.payee === "Corner cafe").length, 1);
});

test("production net worth history needs two different points that are not the seed curve", () => {
  const seed = seedSnapshots().points;
  const legacy = [1718826, 1733960, 1726393, 1749094, 1743018, 1761133, 1764113, 1755056, 1777757, 1786815, 1780738, 1803439, 1812497, 1806420, 1824535, 1830611, 1847236];
  assert.equal(hasNetWorthHistory(seed), false);
  assert.equal(hasNetWorthHistory(seed.map((value) => value - 50_000)), false);
  assert.equal(hasNetWorthHistory(legacy), false);
  assert.equal(hasNetWorthHistory(legacy.map((value) => value - 1_000_000)), false);
  assert.equal(hasNetWorthHistory(seedSnapshots().series["1W"]), false);
  assert.equal(hasNetWorthHistory(seedSnapshots().series.All), false);
  assert.equal(hasNetWorthHistory([-11_553_311]), false);
  assert.equal(hasNetWorthHistory([-11_553_311, -11_553_311]), false);
  assert.equal(hasNetWorthHistory([-11_600_000, -11_553_311]), true);
  assert.equal(showNetWorthChart(true, false), false);
  assert.equal(showNetWorthChart(true, true), true);
  assert.equal(showNetWorthChart(false, false), true);
});

test("a debts-inclusive net worth uses the period change and the data scale", () => {
  const context = { netWorthCents: -12_919_164, snapshot: seedSnapshots() };
  const ytd = overview(SEED_TRANSACTIONS, NOW, "", "YTD", undefined, context);
  assert.equal(ytd.body.chart.points[0], -13_160_000);
  assert.equal(ytd.body.chart.points.at(-1), -12_919_164);
  assert.equal(ytd.body.chart.caption, "+$2,408.36 (1.8%)");
  assert.equal(ytd.body.chart.changeTone, "up");
  assert.equal(ytd.body.chart.axis.zero, null);
  assert.equal(ytd.body.chart.axis.max < 0, true);
  const week = overview(SEED_TRANSACTIONS, NOW, "", "1W", undefined, context);
  assert.equal(week.body.chart.caption, "+$218.36 (0.2%)");
  assert.equal(week.body.chart.axis.zero, null);
  const year = overview(SEED_TRANSACTIONS, NOW, "", "1Y", undefined, context);
  assert.equal(year.body.chart.caption, "+$4,208.36 (3.2%)");
  assert.equal(year.body.chart.axis.zero, null);
  const all = overview(SEED_TRANSACTIONS, NOW, "", "All", undefined, context);
  assert.equal(all.body.chart.points[0], 2_240_000);
  assert.equal(all.body.chart.caption, "−$151,591.64");
  assert.equal(all.body.chart.caption.includes("%"), false);
  assert.equal(all.body.chart.changeTone, "down");
  assert.equal(all.body.chart.axis.zero, 0);
  assert.equal(periodChange(0, 500).text, "+$5.00");
  assert.equal(periodChange(100, 2000).hidePercent, true);
  assert.equal(periodChange(500, -100).hidePercent, true);
  assert.equal(periodChange(-13_160_000, -12_919_164).text, "+$2,408.36 (1.8%)");
  const far = chartAxis([-13_160_000, -12_919_164]);
  assert.equal(far.zero, null);
  assert.equal(far.max < 0, true);
  const cross = chartAxis([2_240_000, -12_919_164]);
  assert.equal(cross.zero, 0);
  assert.equal(cross.max > 0, true);
});

test("a stored snapshot without series keeps weekly spend off the net-worth change", () => {
  const stored = { points: [1_718_826, 1_847_236], netWorthCents: 1_847_236 };
  const context = { netWorthCents: 1_847_236, snapshot: stored };
  const week = overview(SEED_TRANSACTIONS, NOW, "", "1W", undefined, context);
  const month = overview(SEED_TRANSACTIONS, NOW, "", "1M", undefined, context);
  assert.equal(week.body.chart.kind, "weekly");
  assert.equal(month.body.chart.kind, "weekly");
  assert.deepEqual(week.body.chart.points, [38543]);
  assert.deepEqual(month.body.chart.points, [74057, 38543]);
  assert.equal(week.body.chart.axis.zero, null);
  assert.equal(month.body.chart.axis.zero, null);
  assert.equal(chartAxis([38543, 74057]).zero, 0);
  for (const view of [week, month]) {
    assert.equal(view.body.chart.caption, "");
    assert.equal(view.body.chart.changeTone, undefined);
    assert.equal(view.body.chart.startCents, undefined);
    assert.equal(view.body.chart.endCents, undefined);
    assert.notEqual(view.body.chart.caption, periodChange(view.body.chart.points[0], 1_847_236).text);
  }
  const negative = { points: [-11_600_000, -11_553_311], netWorthCents: -11_553_311 };
  const spent = overview(SEED_TRANSACTIONS, NOW, "", "1W", undefined, { netWorthCents: -11_553_311, snapshot: negative });
  assert.equal(spent.body.chart.kind, "weekly");
  assert.deepEqual(spent.body.chart.points, [38543]);
  assert.equal(spent.body.chart.axis.zero, null);
  assert.equal(spent.body.chart.caption, "");
  assert.equal(spent.body.chart.startCents, undefined);
  assert.equal(spent.body.chart.endCents, undefined);
  assert.notEqual(spent.body.chart.caption, periodChange(38543, -11_553_311).text);
  const ytd = overview(SEED_TRANSACTIONS, NOW, "", "YTD", undefined, { netWorthCents: -12_919_164, snapshot: seedSnapshots() });
  assert.equal(ytd.body.chart.kind, "net-worth");
  assert.equal(ytd.body.chart.caption, "+$2,408.36 (1.8%)");
  assert.equal(ytd.body.chart.axis.zero, null);
});

test("a ledger refresh keeps the Shell correction until a confirmed reset", () => {
  const refreshed = simulateLedgerRefresh(SEED_TRANSACTIONS, NOW);
  const shell = refreshed.find((row) => row.id === "fin-shell");
  assert.equal(shell.ledger.latest.amountCents, -2418);
  assert.equal(shell.ledger.latest.category, "shopping");
  assert.equal(shell.correction.category, "transport");
  assert.equal(refreshed.find((row) => row.id === "fin-pizza").ledger, undefined);
  const during = capsForWeek(refreshed, "2026-11-09");
  assert.equal(during.find((cap) => cap.slug === "transport").spentCents, 4718);
  assert.equal(during.find((cap) => cap.slug === "shopping").spentCents, 1800);
  const reset = resetLedger(refreshed, "fin-shell");
  assert.equal(reset.status, 200);
  assert.equal(reset.body.corrected, false);
  assert.equal(reset.body.category, "shopping");
  assert.equal(reset.body.amountCents, -2418);
  assert.equal(capsForWeek(reset.rows, "2026-11-09").find((cap) => cap.slug === "shopping").spentCents, 4218);
  assert.equal(resetLedger(SEED_TRANSACTIONS, "fin-pizza").status, 400);
  assert.equal(resetLedger(SEED_TRANSACTIONS, "missing").status, 404);
});

test("saving monthly budgets confirms the estimates and leaves blanks empty", async () => {
  const budgets = {
    "dining-out": 34667,
    groceries: 52000,
    transport: 26000,
    subscriptions: 23833,
    shopping: 32500,
    utilities: null,
    "health-fitness": null,
    fun: null,
    school: null,
    other: null,
  };
  const blank = parseMonthlyBudgets({ ...budgets, "dining-out": null, groceries: null, transport: null, subscriptions: null, shopping: null });
  assert.equal(blank.ok, true);
  assert.equal(parseMonthlyBudgets({ ...budgets, dining: -1, "dining-out": -1 }).ok, false);
  const store = {};
  installMemoryFinance(store);
  assert.equal(store.financeCategories(NOW, "month").estimates, true);
  const saved = await store.financeSaveBudgets({ budgets });
  assert.equal(saved.status, 200);
  const after = store.financeCategories(NOW, "month");
  assert.equal(after.estimates, false);
  assert.equal(after.categories.find((item) => item.slug === "utilities").capCents, null);
  assert.equal(after.categories.find((item) => item.slug === "dining-out").estimate, false);
  const view = store.financeOverview(NOW, "", "YTD");
  assert.equal(view.body.month.saved, true);
  assert.equal(view.body.month.planCents, 169000);
});

test("seed income vs spent matches the overview month and week tables", () => {
  const flow = incomeSpent([], "2026-11-10", true);
  assert.deepEqual(
    flow.Month.map((row) => [row.label, row.incomeCents, row.spentCents, row.over, row.current]),
    [
      ["Jun", 470000, 382000, false, false],
      ["Jul", 470000, 416000, false, false],
      ["Aug", 470000, 354000, false, false],
      ["Sep", 470000, 428000, false, false],
      ["Oct", 470000, 512000, true, false],
      ["Nov", 235000, 112600, false, true],
    ],
  );
  assert.equal(flow.Month.find((row) => row.key === "2026-11").title, "November");
  assert.equal(flow.Month.find((row) => row.key === "2026-10").title, "October");
  assert.deepEqual(
    flow.Week.map((row) => [row.key, row.incomeCents, row.spentCents, row.over, row.title]),
    [
      ["2026-09-28", 0, 118000, true, "Sep 28"],
      ["2026-10-05", 235000, 142000, false, "Oct 5"],
      ["2026-10-12", 0, 98000, true, "Oct 12"],
      ["2026-10-19", 235000, 129000, false, "Oct 19"],
      ["2026-10-26", 0, 143000, true, "Oct 26"],
      ["2026-11-09", 235000, 112600, false, "This week"],
    ],
  );
  assert.equal(flow.Quarter.at(-1).title, "This quarter");
  assert.equal(flow.Quarter.at(-1).incomeCents, 705000);
  assert.equal(flow.Quarter.at(-1).spentCents, 624600);
  assert.equal(flow.Quarter.length, 6);
  assert.equal(flow.Year.find((row) => row.key === "2025").over, true);
  assert.equal(flow.Year.at(-1).title, "This year");
  assert.equal(flow.Year.at(-1).incomeCents, 4935000);
  assert.equal(flow.Year.at(-1).spentCents, 4204600);
  const seeded = overview(SEED_TRANSACTIONS, NOW, "", "YTD");
  assert.equal(seeded.body.flow.Month.find((row) => row.key === "2026-10").incomeCents, 470000);
});

test("production income vs spent sums stored transactions and skips the synthetic table", () => {
  const txns = [
    { id: "in", date: "2026-11-09", type: "income", amountCents: 10000 },
    { id: "out", date: "2026-11-10", type: "expense", amountCents: -400 },
    { id: "back", date: "2026-11-10", type: "refund", amountCents: 100 },
    { id: "move", date: "2026-11-09", type: "transfer", amountCents: -5000 },
    { id: "oct", date: "2026-10-15", type: "expense", amountCents: -2500 },
  ];
  const flow = incomeSpent(txns, "2026-11-10", false);
  assert.equal(flow.Month.length, 6);
  assert.equal(flow.Week.length, 6);
  assert.equal(flow.Quarter.length, 6);
  assert.equal(flow.Year.length, 6);
  const november = flow.Month.find((row) => row.key === "2026-11");
  assert.equal(november.incomeCents, 10000);
  assert.equal(november.spentCents, 300);
  assert.equal(november.over, false);
  assert.equal(november.current, true);
  const october = flow.Month.find((row) => row.key === "2026-10");
  assert.equal(october.incomeCents, 0);
  assert.equal(october.spentCents, 2500);
  assert.equal(october.over, true);
  assert.notEqual(october.incomeCents, 470000);
  assert.notEqual(october.spentCents, 512000);
  assert.equal(flow.Week[0].key, "2026-10-05");
  assert.equal(flow.Week.at(-1).key, "2026-11-09");
  assert.equal(flow.Week.at(-1).title, "This week");
  assert.equal(flow.Week.find((row) => row.key === "2026-11-02").key, "2026-11-02");
  const empty = incomeSpent([], "2026-11-10", false);
  assert.equal(empty.Month.length, 6);
  assert.equal(empty.Month.every((row) => row.incomeCents === 0 && row.spentCents === 0), true);
  assert.equal(empty.Week[0].key, "2026-10-05");
  const stored = overview(SEED_TRANSACTIONS, NOW, "", "YTD", undefined, { env: { VERCEL_ENV: "production" } });
  const storedOctober = stored.body.flow.Month.find((row) => row.key === "2026-10");
  assert.equal(storedOctober.incomeCents, 0);
  assert.equal(storedOctober.spentCents, 4820);
  assert.equal(stored.body.flow.Month.find((row) => row.key === "2026-11").incomeCents, 235000);
  assert.equal(stored.body.flow.Week[0].key, "2026-10-05");
  assert.notEqual(stored.body.flow.Week[0].key, "2026-09-28");
  assert.equal(stored.body.flow.Week.find((row) => row.key === "2026-11-02").spentCents > 0, true);
  assert.equal(stored.body.chart.kind, "net-worth");
});
