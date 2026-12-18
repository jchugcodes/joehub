/**
 * FY Wealth: "Am I getting ahead?" The pure logic behind the Wealth screen (components/FinanceWealth.tsx). The
 * overview answer carries the result as `wealth` when asked with `?wealth=1` (lib/api.mjs), so the screen makes one
 * request.
 *
 * - Net worth history is the daily balance snapshot (headline.mjs, one row per America/Detroit day). Nothing is
 *   invented: a day with no row has no point. The change is the last point minus the first recorded one.
 * - The pace is the average daily change over the last PACE_DAYS days of history (or all of it when shorter), from
 *   the first row in that window to the last. It needs at least MIN_PACE_DAYS days between them. Carried forward,
 *   it is the dotted line, and when net worth is below zero and rising it dates the day it reaches zero.
 * - Have and Owe are the roll-up's assets and debt (balanceTotals), the same figures Accounts shows.
 * - A goal is behind when its monthly amount, paid each month from next month through its target month, does not
 *   reach the target, or the target month has passed short of it. A goal with no target date is never judged.
 * - Debt-free is the avalanche plan from payoff.mjs: highest rate first, minimums rolling on. The screen re-runs it
 *   for each extra amount, so the month moves as the slider does.
 *
 * Money is whole cents. Days are YYYY-MM-DD, months YYYY-MM.
 */
import { addDays } from "./bills.mjs";
import { daysBetween } from "./checkin.mjs";
import { accountInRollup, goalIsHidden, isLiabilityType } from "./finance.mjs";
import { accountsView } from "./accounts-view.mjs";
import { balanceTotals } from "./headline.mjs";
import { payoffPlans } from "./payoff.mjs";
import { planGoals } from "./plan.mjs";

export const PACE_DAYS = 90;
export const MIN_PACE_DAYS = 14;
// A zero date further out than this is not worth a date.
const MAX_ZERO_DAYS = 365 * 10;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const YMD = /^\d{4}-\d{2}-\d{2}$/;

function list(value) {
  return Array.isArray(value) ? value.filter(Boolean) : [];
}

function whole(value) {
  return Number.isInteger(value) ? value : null;
}

/** "Apr 2027" from "2027-04" or "2027-04-12". */
export function monthName(ym) {
  if (typeof ym !== "string" || !/^\d{4}-\d{2}/.test(ym)) return "";
  return `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
}

/** Dated points only, one per day, oldest first. */
function cleanPoints(points) {
  const byDate = new Map();
  for (const point of list(points)) {
    if (!YMD.test(String(point.date)) || !Number.isInteger(point.cents)) continue;
    byDate.set(point.date, { date: point.date, cents: point.cents });
  }
  return [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
}

/**
 * The average daily change over the last `window` days of history, in cents a day (a fraction is kept), or null
 * with fewer than `min` days between the first and last points used.
 */
export function netWorthPace(points, { window = PACE_DAYS, min = MIN_PACE_DAYS } = {}) {
  const rows = cleanPoints(points);
  if (rows.length < 2) return null;
  const last = rows[rows.length - 1];
  const from = addDays(last.date, -window);
  const first = rows.find((row) => row.date >= from) || rows[0];
  const days = daysBetween(first.date, last.date);
  if (!days || days < min) return null;
  return { perDayCents: (last.cents - first.cents) / days, from: first.date, to: last.date, days };
}

/** The dotted line: the pace carried forward `ahead` days from the last point, as dated points. */
export function paceLine(last, pace, ahead) {
  if (!last || !pace || !Number.isInteger(ahead) || ahead <= 0) return [];
  return [
    { date: last.date, cents: last.cents },
    { date: addDays(last.date, ahead), cents: Math.round(last.cents + pace.perDayCents * ahead) },
  ];
}

/** The day net worth reaches zero at this pace: only when it is below zero now and rising. */
export function zeroDate(last, pace) {
  if (!last || !pace || last.cents >= 0 || pace.perDayCents <= 0) return null;
  const days = Math.ceil(-last.cents / pace.perDayCents);
  return days <= MAX_ZERO_DAYS ? addDays(last.date, days) : null;
}

/**
 * Net worth over time: the recorded points, the change since the first recorded day, the pace and its dotted line.
 * `valueCents` is today's live figure (the hero number); the line ends on the last recorded point.
 */
export function netWorthHistory(points, valueCents = null) {
  const rows = cleanPoints(points);
  const first = rows[0] || null;
  const last = rows[rows.length - 1] || null;
  const pace = netWorthPace(rows);
  const ahead = pace ? Math.min(PACE_DAYS, Math.max(30, pace.days)) : 0;
  return {
    valueCents: whole(valueCents) ?? (last ? last.cents : null),
    points: rows,
    historyStart: first ? first.date : null,
    change: rows.length >= 2 ? { deltaCents: last.cents - first.cents, since: first.date } : null,
    pace: pace ? { perDayCents: Math.round(pace.perDayCents), from: pace.from, days: pace.days } : null,
    ahead: pace ? paceLine(last, pace, ahead) : [],
    zero: zeroDate(last, pace),
  };
}

/** Whole months from `today`'s month to the target month: Dec 2026 to Jul 2027 is 7 payments (Jan through Jul). */
export function monthsUntil(today, targetDate) {
  if (!YMD.test(String(today)) || !YMD.test(String(targetDate))) return null;
  const index = (ymd) => Number(ymd.slice(0, 4)) * 12 + Number(ymd.slice(5, 7)) - 1;
  return index(targetDate) - index(today);
}

/**
 * Where a goal stands: "done" when saved reaches the target, "behind" when the monthly amount will not get there by
 * the target month (or the month has passed), "on-track" when it will, and "open" with no target date to judge by.
 */
export function goalPace(goal, today) {
  const saved = Number.isInteger(goal && goal.savedCents) ? goal.savedCents : 0;
  const target = Number.isInteger(goal && goal.targetCents) ? goal.targetCents : 0;
  if (target > 0 && saved >= target) return "done";
  if (target <= 0) return "open";
  const months = monthsUntil(today, goal && goal.targetDate);
  if (months == null) return "open";
  const monthly = Number.isInteger(goal.monthlyCents) && goal.monthlyCents > 0 ? goal.monthlyCents : 0;
  if (months <= 0) return "behind";
  return saved + monthly * months >= target ? "on-track" : "behind";
}

/** The goals Wealth shows: the active ones, in the colors Plan gives them, each with how far along and its pace. */
export function wealthGoals(goals, today) {
  const active = list(goals).filter((goal) => goal.slug && !goalIsHidden(goal));
  const colored = planGoals(active);
  return colored.map((row, at) => {
    const goal = active[at];
    const targetDate = typeof goal.targetDate === "string" && YMD.test(goal.targetDate) ? goal.targetDate : null;
    return { ...row, savedCents: whole(goal.savedCents) ?? 0, targetCents: whole(goal.targetCents) ?? 0, targetDate, by: targetDate ? monthName(targetDate) : "", pace: goalPace(goal, today) };
  });
}

/** The debts the payoff runs on: liabilities counted in net worth, as payoff.mjs reads them. */
export function wealthDebts(accounts) {
  return list(accounts).filter((account) => isLiabilityType(account.type) && accountInRollup(account));
}

/**
 * The debt-free month for one extra amount, on the avalanche plan, and how many months sooner than with no extra.
 * `debts` are the ones payoff.mjs can run (its `debts` list); `today` dates the month.
 */
export function debtFree(debts, extraCents, today) {
  const extra = Number.isInteger(extraCents) && extraCents > 0 ? extraCents : 0;
  const run = (amount) => payoffPlans(debts, { extraCents: amount, strategy: "avalanche", today }).plans[0] || null;
  const plan = run(extra);
  if (!plan) return null;
  const base = extra ? run(0) : plan;
  // Null when minimums alone never clear it: there is no month to be sooner than.
  const sooner = plan.months != null && base && base.months != null ? base.months - plan.months : null;
  return {
    extraCents: extra,
    never: plan.never,
    months: plan.months,
    month: plan.debtFree,
    soonerMonths: sooner,
    first: plan.payoffs.length ? plan.payoffs[0] : null,
  };
}

/** "1 yr 3 mo", "5 mo". */
export function monthsText(months) {
  const years = Math.floor(months / 12);
  const rest = months % 12;
  if (!years) return `${rest} mo`;
  return rest ? `${years} yr ${rest} mo` : `${years} yr`;
}

/** The order the extra goes in: highest rate first, then smallest balance (the avalanche order). */
export function avalancheOrder(debts) {
  return [...list(debts)].sort((a, b) => b.rateBps - a.rateBps || a.balanceCents - b.balanceCents || String(a.id).localeCompare(String(b.id)));
}

/** The slider's top for the extra payment: twice the minimums, at least $500, rounded up to $50. */
export function extraMax(debts) {
  const minimums = list(debts).reduce((sum, debt) => sum + (Number.isInteger(debt.minimumCents) ? debt.minimumCents : 0), 0);
  return Math.ceil(Math.max(50_000, minimums * 2) / 5_000) * 5_000;
}

/**
 * Everything Wealth shows, from the accounts, the goals and the overview's net worth card (range All).
 * `card` is the headline card: its points are dated daily rows, or undated preview points that are not history.
 */
export function wealthSnapshot({ accounts, groups = [], goals, card, today }) {
  const all = list(accounts);
  const totals = balanceTotals(all);
  const daily = card && card.source === "daily" ? card.points : [];
  const history = netWorthHistory(daily, all.length ? totals.netWorthCents : card ? card.valueCents : null);
  const view = accountsView(all, groups);
  const payoff = payoffPlans(wealthDebts(all), { strategy: "avalanche", today });
  return {
    today,
    empty: all.filter(accountInRollup).length === 0,
    netWorth: { ...history, historyStart: history.historyStart || (card && card.historyStart) || null },
    haveCents: totals.assetsCents,
    oweCents: totals.debtCents,
    sides: view.sides.map((side) => ({
      key: side.key,
      label: side.key === "debt" ? "Owe" : "Have",
      totalCents: side.totalCents,
      groups: [...side.parents.map((group) => ({ name: group.name, totalCents: group.totalCents, count: group.accounts.length })), ...side.groups.map((group) => ({ name: group.name, totalCents: group.totalCents, count: group.accounts.length }))],
    })),
    goals: wealthGoals(goals, today),
    debts: payoff.debts,
    unknownDebts: payoff.unknown.map((debt) => ({ id: debt.id, name: debt.name, balanceCents: debt.balanceCents, reason: debt.reason })),
  };
}
