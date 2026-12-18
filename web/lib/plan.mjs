/**
 * FW Finance Plan: the pure logic behind the Plan screen and the Edit plan sheet (components/FinancePlan.tsx).
 * GET /api/finance/plan answers with planSnapshot(), so the screen makes one request; PATCH /api/finance/plan saves
 * the bucket budgets and the goal monthly amounts together (applyPlanSave in finance.mjs).
 *
 * The month's money splits into Bills, Goals and the Flexible buckets; whatever is left of income has no job yet (Open).
 * - Income is every recurring income payday that falls in this calendar month.
 * - Bills are every bill charge that falls in this month, from the day the bill was added and up to its last
 *   installment. A charge before today has autopaid, except an unmarked one on the stored due date, which is overdue;
 *   a bill Joe marked paid is paid through its due date.
 * - Goals are the monthly amounts of the goals that are not paused or inactive.
 * - Flexible is the sum of the bucket budgets. Spent is this month's spending, less bill payments (they are under
 *   Bills already) and excluded transactions, and never hidden buckets. Left = Flexible - Spent.
 * - Open = Income - Bills - Goals - Flexible. Below zero the plan is over income, and Edit plan holds Save.
 * - Week caps are the weekly caps that already exist (the caps envelope on Spending); the week is Monday to Sunday.
 * - The three-month average of a bucket is its spending over the three whole months before this one, divided by how
 *   much of that window has data: a month before the first transaction counts for nothing, and the month the history
 *   starts in counts for the part of it that is covered. This month never counts, since it is not over.
 *
 * Money is whole cents. Days are America/Detroit calendar days as YYYY-MM-DD.
 */
import { billDone } from "./bills-view.mjs";
import {
  addDays,
  daysLeft as weekDaysLeft,
  detroitYmd,
  effective,
  goalIsHidden,
  hiddenSlugSet,
  pageCategories,
  resolvedMonthlyCents,
  spendCents,
  weekStart,
} from "./finance.mjs";
import { bucketColors, bucketIcon } from "./now.mjs";

export const AVERAGE_MONTHS = 3;
export const RECENT_LIMIT = 10;
const GOAL_PALETTE = ["blue", "gold", "cyan", "pink", "violet"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function dated(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function list(value) {
  return Array.isArray(value) ? value.filter(Boolean) : [];
}

function cents(value) {
  return Number.isInteger(value) ? value : 0;
}

function dayNumber(ymd) {
  const [year, month, day] = ymd.split("-").map(Number);
  return Math.round(Date.UTC(year, month - 1, day) / 86_400_000);
}

/** The anchor date moved by whole months, clamped to the end of a shorter month (Jan 31 + 1 is Feb 28). */
function plusMonths(ymd, count) {
  const [year, month, day] = ymd.split("-").map(Number);
  const first = new Date(Date.UTC(year, month - 1 + count, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(day, last))).toISOString().slice(0, 10);
}

function monthIndex(ymd) {
  const [year, month] = ymd.split("-").map(Number);
  return year * 12 + month - 1;
}

/** The calendar month a day is in: first and last day, its length, and the day of the month. */
export function monthOf(today) {
  const [year, month] = today.split("-").map(Number);
  const start = `${today.slice(0, 7)}-01`;
  const end = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
  const days = Number(end.slice(8));
  const day = Number(today.slice(8));
  // Today counts as a day left, as the week's count does on Now.
  return { start, end, days, day, daysLeft: days - day + 1, label: MONTHS[month - 1] };
}

/** The month `count` months before (negative) or after the one `today` is in. */
export function shiftMonth(today, count) {
  return monthOf(plusMonths(`${today.slice(0, 7)}-01`, count));
}

/**
 * Every date from `start` to `end` (inclusive) on which something that repeats from `anchor` lands, both before and
 * after the anchor, so a payday stored as the next one still finds the one earlier in the month. Monthly and yearly
 * dates keep the anchor's day, clamped to the end of a shorter month.
 */
export function occurrencesIn(anchor, recurrence, start, end) {
  if (!dated(anchor) || !dated(start) || !dated(end) || start > end) return [];
  const out = [];
  if (recurrence === "weekly" || recurrence === "biweekly") {
    const span = recurrence === "biweekly" ? 14 : 7;
    const steps = Math.ceil((dayNumber(start) - dayNumber(anchor)) / span);
    for (let date = addDays(anchor, steps * span), guard = 0; date <= end && guard < 60; date = addDays(date, span), guard += 1) out.push(date);
    return out;
  }
  const step = recurrence === "yearly" ? 12 : 1;
  const from = monthIndex(start) - monthIndex(anchor);
  const to = monthIndex(end) - monthIndex(anchor);
  for (let count = from; count <= to; count += 1) {
    if (((count % step) + step) % step !== 0) continue;
    const date = plusMonths(anchor, count);
    if (date >= start && date <= end) out.push(date);
  }
  return out;
}

/** This month's income: every payday of every recurring income with an amount. */
export function monthIncome(income, today) {
  const month = monthOf(today);
  let total = 0;
  let count = 0;
  for (const item of list(income)) {
    if (!Number.isInteger(item.amountCents) || item.amountCents <= 0) continue;
    const dates = occurrencesIn(item.nextDate, item.recurrence, month.start, month.end);
    total += dates.length * item.amountCents;
    count += dates.length;
  }
  return { cents: total, count };
}

/** The Detroit day a bill was added, or null when it has no usable createdAt (ms or an ISO string). */
function createdDay(bill) {
  const raw = bill && bill.createdAt;
  const ms = typeof raw === "number" ? raw : typeof raw === "string" ? Date.parse(raw) : NaN;
  return Number.isFinite(ms) ? detroitYmd(ms) : null;
}

/**
 * The days a bill charges this month. Charges are found on both sides of the stored due date, then trimmed to what
 * can really happen: none before the day the bill was added (when that is known), none after endsOn, and with
 * endsAfter at most that many from the due date on.
 */
export function billChargesIn(bill, start, end) {
  let dates = occurrencesIn(bill.dueDate, bill.recurrence, start, end);
  const added = createdDay(bill);
  if (added) dates = dates.filter((date) => date >= added);
  if (dated(bill.endsOn)) dates = dates.filter((date) => date <= bill.endsOn);
  if (Number.isInteger(bill.endsAfter) && bill.endsAfter > 0) {
    // The due date is the first of the endsAfter payments left; any charge after the last one never happens.
    const last = occurrencesIn(bill.dueDate, bill.recurrence, bill.dueDate, end)[bill.endsAfter - 1];
    if (last) dates = dates.filter((date) => date <= last);
  }
  return dates;
}

/**
 * This month's bills, one row per bill: what it costs this month, the date of its next unpaid charge (or its last
 * one), and whether it is paid. A charge before today has autopaid, except the one on the stored due date: the due
 * date is the bill's next unpaid charge, so while it is unmarked and behind today it is overdue. A bill Joe marked
 * paid is paid through its due date.
 *
 * When the due date is this month, the row follows that one charge (a weekly bill has several), so the check and the
 * tap agree. `toggle` says what a tap does while that due date is today or later: "paid" marks it paid, "undo" takes
 * the mark back. It is null once the date has passed (paid or overdue): the Bills page settles those.
 */
export function monthBills(bills, today) {
  const month = monthOf(today);
  const rows = [];
  for (const bill of list(bills)) {
    if (!dated(bill.dueDate) || billDone(bill, today)) continue;
    const dates = billChargesIn(bill, month.start, month.end);
    if (!dates.length) continue;
    const each = Number.isInteger(bill.amountCents) ? Math.abs(bill.amountCents) : 0;
    const marked = bill.paid === true;
    const paidOn = (date) => (date === bill.dueDate ? marked : date < today || (marked && date < bill.dueDate));
    const open = dates.filter((date) => !paidOn(date));
    const onDue = dates.includes(bill.dueDate);
    const overdue = onDue && !marked && bill.dueDate < today;
    let toggle = null;
    if (onDue && bill.dueDate >= today) toggle = marked ? "undo" : Number.isInteger(bill.amountCents) ? "paid" : null;
    rows.push({
      id: String(bill.id || ""),
      name: String(bill.name || "Bill"),
      amountCents: each,
      count: dates.length,
      totalCents: each * dates.length,
      date: overdue ? bill.dueDate : open.length ? open[0] : dates[dates.length - 1],
      paid: onDue ? marked : open.length === 0,
      overdue,
      toggle,
    });
  }
  rows.sort((a, b) => Number(a.paid) - Number(b.paid) || a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
  return {
    rows,
    totalCents: rows.reduce((sum, row) => sum + row.totalCents, 0),
    paidCount: rows.filter((row) => row.paid).length,
  };
}

/** A transaction that pays a bill. Bills are their own line in the plan, so it is not flexible spending. */
export function isBillPayment(row) {
  return Boolean(row && (row.billId || row.source === "bill"));
}

/**
 * Flexible spending by bucket slug from `start` to `end`, in cents. Bill payments, excluded rows and hidden buckets
 * stay out; spending with no bucket (or a bucket no longer listed) is under "uncategorized".
 */
export function flexibleSpend(txns, start, end, categories) {
  const hidden = hiddenSlugSet(categories);
  const listed = new Set(pageCategories(categories).map((category) => category.slug));
  const out = {};
  for (const raw of list(txns)) {
    const row = effective(raw);
    if (!dated(row.date) || row.date < start || row.date > end || isBillPayment(row)) continue;
    if (row.category && hidden.has(row.category)) continue;
    const amount = spendCents(row);
    if (!amount) continue;
    const slug = row.category && listed.has(row.category) ? row.category : "uncategorized";
    out[slug] = (out[slug] || 0) + amount;
  }
  return out;
}

/** The first day with any transaction, or null with none. History starts there. */
export function firstDataDay(txns) {
  let first = null;
  for (const raw of list(txns)) {
    const date = effective(raw).date;
    if (dated(date) && (!first || date < first)) first = date;
  }
  return first;
}

/**
 * Each bucket's average month over the three whole months before this one, in whole cents. A month before the
 * history starts holds no data and does not count; the month the history starts in counts for the share of its days
 * that are covered. Null when no part of the window has data.
 */
export function threeMonthAverages(txns, today, categories, months = AVERAGE_MONTHS) {
  const first = firstDataDay(txns);
  const window = Array.from({ length: months }, (_, at) => shiftMonth(today, -(months - at)));
  let covered = 0;
  for (const month of window) {
    if (!first || first > month.end) continue;
    if (first <= month.start) covered += 1;
    else covered += (dayNumber(month.end) - dayNumber(first) + 1) / month.days;
  }
  const slugs = [...pageCategories(categories).map((category) => category.slug), "uncategorized"];
  if (covered <= 0) return { covered: 0, averages: Object.fromEntries(slugs.map((slug) => [slug, null])) };
  const spent = flexibleSpend(txns, window[0].start, window[window.length - 1].end, categories);
  return { covered, averages: Object.fromEntries(slugs.map((slug) => [slug, Math.round((spent[slug] || 0) / covered)])) };
}

/** The budget a bucket starts from in a first plan: its average to the nearest whole dollar. */
export function draftCents(averageCents) {
  if (!Number.isInteger(averageCents) || averageCents <= 0) return 0;
  return Math.round(averageCents / 100) * 100;
}

/** The first plan, drafted from the three-month averages: { slug: cents } for every bucket. */
export function draftBudgets(buckets) {
  return Object.fromEntries(list(buckets).map((bucket) => [bucket.slug, draftCents(bucket.avgCents)]));
}

function sum(values) {
  return Object.values(values || {}).reduce((total, value) => total + (Number.isInteger(value) && value > 0 ? value : 0), 0);
}

/**
 * The split of a month's income: what is planned (bills, goals and the flexible budgets), what is still open, and
 * whether the plan is over income. With no income entered the plan can't be judged, so it is never over.
 */
export function planTotals({ incomeCents = 0, billsCents = 0, goals = {}, budgets = {} }) {
  const goalsCents = sum(goals);
  const flexCents = sum(budgets);
  const plannedCents = cents(billsCents) + goalsCents + flexCents;
  const openCents = cents(incomeCents) - plannedCents;
  const judged = cents(incomeCents) > 0;
  return { goalsCents, flexCents, plannedCents, openCents, over: judged && openCents < 0, overCents: judged && openCents < 0 ? -openCents : 0, judged };
}

/** Left to spend and the parts of the hero's bar, in the fixed order Bills, Goals, Spent, Left, Open. */
export function leftToSpend({ incomeCents = 0, billsCents = 0, goalsCents = 0, flexCents = 0, spentCents = 0 }) {
  const leftCents = flexCents - spentCents;
  const openCents = incomeCents - billsCents - goalsCents - flexCents;
  return {
    leftCents,
    over: leftCents < 0,
    openCents,
    parts: [
      { name: "Bills", cents: Math.max(0, billsCents) },
      { name: "Goals", cents: Math.max(0, goalsCents) },
      { name: "Spent", cents: Math.max(0, spentCents) },
      { name: "Left", cents: Math.max(0, leftCents) },
      { name: "Open", cents: Math.max(0, openCents), hatch: true },
    ],
  };
}

/** This week's caps: every bucket with a weekly cap, what it spent Monday to today, and what is left of the caps. */
export function weekCaps(buckets) {
  const capped = list(buckets).filter((bucket) => Number.isInteger(bucket.weekCapCents) && bucket.weekCapCents > 0);
  const capCents = capped.reduce((total, bucket) => total + bucket.weekCapCents, 0);
  const spentCents = capped.reduce((total, bucket) => total + cents(bucket.weekSpentCents), 0);
  return { count: capped.length, capCents, spentCents, leftCents: capCents - spentCents, over: spentCents > capCents };
}

/** How full a bar is: spent over the budget, 0..100. Spending with no budget is a full bar. */
export function fillPct(spentCents, budgetCents) {
  if (!Number.isInteger(budgetCents) || budgetCents <= 0) return spentCents > 0 ? 100 : 0;
  return Math.max(0, Math.min(100, (Math.max(0, spentCents) / budgetCents) * 100));
}

function goalPct(goal) {
  if (!Number.isInteger(goal.targetCents) || goal.targetCents <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((cents(goal.savedCents) / goal.targetCents) * 100)));
}

/** The goals the plan pays into: not paused or inactive, each with its monthly amount and how far along it is. */
export function planGoals(goals) {
  return list(goals)
    .filter((goal) => goal.slug && !goalIsHidden(goal))
    .map((goal, at) => ({
      slug: String(goal.slug),
      name: String(goal.name || goal.slug),
      monthlyCents: Number.isInteger(goal.monthlyCents) && goal.monthlyCents > 0 ? goal.monthlyCents : 0,
      pct: goalPct(goal),
      color: `var(--data-${GOAL_PALETTE[at % GOAL_PALETTE.length]})`,
    }));
}

function recentRows(txns, start, end, categories) {
  const names = new Map(pageCategories(categories, { includeHidden: true }).map((category) => [category.slug, category.name]));
  return list(txns)
    .map(effective)
    .filter((row) => dated(row.date) && row.date >= start && row.date <= end && row.excluded !== true && (row.type === "expense" || row.type === "refund" || row.type === "income"))
    .sort((a, b) => b.date.localeCompare(a.date) || String(b.id).localeCompare(String(a.id)))
    .slice(0, RECENT_LIMIT)
    .map((row) => ({
      id: String(row.id),
      payee: String(row.payee || ""),
      amountCents: cents(row.amountCents),
      date: row.date,
      type: row.type,
      category: row.category || null,
      bucket: row.category ? names.get(row.category) || "" : "",
    }));
}

/**
 * Everything the Plan screen and Edit plan need, from the finance bundle (transactions, categories, caps, whether
 * budgets were saved, goals), the bills and the recurring income.
 */
export function planSnapshot({ transactions, categories, caps = {}, saved = false, bills = [], goals = [], income = [], now = Date.now() }) {
  const today = detroitYmd(now);
  const month = monthOf(today);
  const week = weekStart(today);
  const listed = pageCategories(categories);
  const colors = bucketColors(listed.map((category) => category.slug));
  const monthSpend = flexibleSpend(transactions, month.start, today, categories);
  const weekSpend = flexibleSpend(transactions, week, today, categories);
  const { averages, covered } = threeMonthAverages(transactions, today, categories);
  const capOf = (category) => (caps && Number.isInteger(caps[category.slug]) ? caps[category.slug] : category.weeklyCapCents);
  const buckets = listed.map((category) => {
    const weekly = capOf(category);
    const budget = resolvedMonthlyCents({ ...category, weeklyCapCents: weekly }).cents;
    return {
      slug: category.slug,
      name: String(category.name || category.slug),
      icon: bucketIcon(category.slug),
      color: `var(--data-${colors[category.slug] || "slate"})`,
      budgetCents: Number.isInteger(budget) && budget > 0 ? budget : 0,
      spentCents: monthSpend[category.slug] || 0,
      weekCapCents: Number.isInteger(weekly) && weekly > 0 ? weekly : null,
      weekSpentCents: weekSpend[category.slug] || 0,
      avgCents: averages[category.slug],
    };
  });
  const uncategorizedCents = monthSpend.uncategorized || 0;
  const billView = monthBills(bills, today);
  const goalRows = planGoals(goals);
  const incomeCents = monthIncome(income, today).cents;
  const goalsCents = goalRows.reduce((total, goal) => total + goal.monthlyCents, 0);
  const flexCents = saved ? buckets.reduce((total, bucket) => total + bucket.budgetCents, 0) : 0;
  const spentCents = buckets.reduce((total, bucket) => total + bucket.spentCents, 0) + uncategorizedCents;
  const split = leftToSpend({ incomeCents, billsCents: billView.totalCents, goalsCents, flexCents, spentCents });
  return {
    today,
    saved: saved === true,
    month: { start: month.start, end: month.end, label: month.label, daysLeft: month.daysLeft },
    week: { start: week, end: addDays(week, 6), daysLeft: weekDaysLeft(today, week) },
    incomeCents,
    billsCents: billView.totalCents,
    goalsCents,
    flexCents,
    spentCents,
    leftCents: split.leftCents,
    openCents: split.openCents,
    over: split.over,
    parts: split.parts,
    buckets,
    uncategorized: { spentCents: uncategorizedCents, avgCents: averages.uncategorized },
    averageMonths: Math.round(covered * 100) / 100,
    weekly: weekCaps(buckets),
    bills: billView,
    goals: goalRows,
    recent: recentRows(transactions, month.start, today, categories),
  };
}
