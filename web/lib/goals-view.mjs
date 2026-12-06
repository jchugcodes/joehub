/**
 * Goals' calm layout (FO, Dec 6): "am I on track?"
 *
 * The headline is the monthly total going to goals: the sum of each counted goal's monthly amount
 * (goalMonthlyCents in finance.mjs, the figure the list heading has always shown). The rows show each
 * goal's monthly amount in their muted line, so the rows visibly add up to the headline. The line under the
 * headline sums saved of target across the same goals. Paused and inactive goals count nowhere and are
 * listed apart, under a muted heading.
 *
 * When no goal has a monthly amount, the headline falls back to saved of target, so the screen still leads
 * with one figure.
 */
import { goalIsHidden, goalMonthlyCents, goalStatus, money } from "./finance.mjs";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function cents(value) {
  return Number.isInteger(value) ? value : null;
}

/** Progress as a whole percent from 0 to 100: from the cents when both are there, else the stored value. */
export function goalPercent(goal) {
  const saved = cents(goal && goal.savedCents);
  const target = cents(goal && goal.targetCents);
  if (saved != null && target != null && target > 0) return Math.max(0, Math.min(100, Math.round((saved / target) * 100)));
  const value = Number(goal && goal.value);
  return Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value))) : 0;
}

/** "Aug 2027" from a stored YYYY-MM-DD target date, or "" when there is none. */
export function goalDateShort(iso) {
  if (typeof iso !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return "";
  const [year, month] = iso.split("-").map(Number);
  return `${MONTHS[month - 1]} ${year}`;
}

/** The saved figure and the target as shown: from the cents when there, else the stored text. */
export function goalFigures(goal) {
  const saved = cents(goal && goal.savedCents);
  const target = cents(goal && goal.targetCents);
  return {
    saved: saved != null ? money(saved) : String((goal && goal.amount) || "$0"),
    target: target != null ? money(target) : String((goal && goal.target) || ""),
  };
}

/** The row's one muted line: percent, then what goes in each month, then any target date or status. */
export function goalLine(goal) {
  const parts = [`${goalPercent(goal)}%`];
  const monthly = cents(goal && goal.monthlyCents);
  if (monthly != null && monthly > 0) parts.push(`${money(monthly)} a month`);
  if (goal && goal.period === "yearly") parts.push("Yearly");
  const date = goalDateShort(goal && goal.targetDate);
  if (date) parts.push(`by ${date}`);
  const status = goalStatus(goal);
  if (status === "not_started") parts.push("Not started");
  else if (status === "paused") parts.push("Paused");
  else if (status === "inactive") parts.push("Inactive");
  return parts.join(" · ");
}

export function goalsView(goals) {
  const rows = (Array.isArray(goals) ? goals : []).filter((goal) => goal && typeof goal.slug === "string");
  const active = rows.filter((goal) => !goalIsHidden(goal));
  const hidden = rows.filter((goal) => goalIsHidden(goal));
  const savedCents = active.reduce((sum, goal) => sum + (cents(goal.savedCents) ?? 0), 0);
  const targetCents = active.reduce((sum, goal) => sum + (cents(goal.targetCents) ?? 0), 0);
  return {
    active,
    hidden,
    count: active.length,
    monthlyCents: goalMonthlyCents(rows),
    savedCents,
    targetCents,
  };
}

/** The muted line under the headline. */
export function goalsSummary(view) {
  const count = `${view.count} ${view.count === 1 ? "goal" : "goals"}`;
  if (view.monthlyCents == null) return count;
  return `${money(view.savedCents)} saved of ${money(view.targetCents)} · ${count}`;
}
