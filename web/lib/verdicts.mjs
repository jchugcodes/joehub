/**
 * FR: every Finance screen says what it means. One plain line under each screen's headline turns the figures
 * into a verdict. Pure logic only; each verdict reads the same figures its screen already shows, so it
 * reconciles with them (FO rule 7), and returns null when there is nothing honest to say.
 *
 * A verdict is { tone, text }. Tone follows the color roles: "warn" only when money is over (a cap or the
 * plan), "gain" only for a rise in net worth, "plain" (muted) otherwise.
 *
 * Dates are America/Detroit calendar days as YYYY-MM-DD strings.
 */
import { daysBetween, dollars, monthCheck } from "./checkin.mjs";
import { billDone, nextAutopay } from "./bills-view.mjs";
import { detroitCalendarDate } from "./detroit-date.mjs";
import { addDays, goalIsHidden, money, weekStart } from "./finance.mjs";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const BILLS_AHEAD_DAYS = 7;

function dated(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function int(value) {
  return Number.isInteger(value) ? value : null;
}

/**
 * The screen's "today", the way the API reads it: an `asOf` in the link is parsed as a time and read as a
 * Detroit day (as financeWhen does on the server), else now.
 */
export function screenToday(asOf = "", now = Date.now()) {
  const parsed = asOf ? Date.parse(asOf) : NaN;
  return detroitCalendarDate(Number.isFinite(parsed) ? parsed : now);
}

/** "Nov 1", with the year when it is not today's year. */
function shortDay(ymd, today) {
  const label = `${MONTHS[Number(ymd.slice(5, 7)) - 1]} ${Number(ymd.slice(8))}`;
  return dated(today) && ymd.slice(0, 4) !== today.slice(0, 4) ? `${label}, ${ymd.slice(0, 4)}` : label;
}

/** About this much a day: whole dollars (rounded down, so it never promises more), cents under $1. */
function perDay(cents, days) {
  const each = Math.floor(cents / days);
  if (each < 1) return null;
  return each >= 100 ? dollars(Math.floor(each / 100) * 100) : money(each, true);
}

/**
 * Spending's week: what is left of the caps through Sunday, or what is over. The figures are the headline's
 * (capped spending of the caps total), so left + spent = caps. A past week gets a past-tense verdict.
 * No caps, no line.
 * @param {{ capsCents: number, cappedSpentCents: number, weekStart: string, today: string }} input
 */
export function weekVerdict({ capsCents, cappedSpentCents, weekStart: start, today } = {}) {
  const caps = int(capsCents);
  const spent = int(cappedSpentCents) ?? 0;
  if (!caps || caps <= 0 || !dated(start) || !dated(today)) return null;
  const left = caps - spent;
  const current = weekStart(today) === start;
  if (!current) {
    if (start > today) return null;
    if (left > 0) return { tone: "plain", text: `Ended ${money(left)} under caps` };
    if (left < 0) return { tone: "warn", text: `Ended ${money(-left)} over caps` };
    return { tone: "plain", text: "Ended right at caps" };
  }
  if (left < 0) return { tone: "warn", text: `${money(-left)} over this week's caps` };
  if (left === 0) return { tone: "plain", text: "Right at this week's caps, nothing left" };
  // Days left through Sunday, today included.
  const days = daysBetween(today, addDays(start, 6)) + 1;
  if (days <= 1) return { tone: "plain", text: `${money(left)} left this week, all for today` };
  const each = perDay(left, days);
  return { tone: "plain", text: each ? `${money(left)} left this week, about ${each} a day` : `${money(left)} left this week` };
}

/**
 * Spending's month: on pace, ahead of pace, or over, against the plan through today. The tone comes from the
 * check-in's monthCheck, so Overview and Spending never disagree. No plan (or the plan is not shown), no line.
 * Without the day of the month (an older answer), no line.
 * @param {{ spentCents: number, planCents: number | null, day?: number, days?: number } | null} month
 */
export function monthVerdict(month, planOn = true) {
  if (!month || !Number.isInteger(month.day) || !Number.isInteger(month.days)) return null;
  const check = monthCheck(month, planOn);
  if (check.tone === "plain") return null;
  const plan = month.planCents;
  const spent = Number.isFinite(month.spentCents) ? month.spentCents : 0;
  if (check.tone === "over") return { tone: "warn", text: `${money(spent - plan)} over this month's plan` };
  const daysLeft = Math.max(1, month.days - Math.min(month.day, month.days) + 1);
  const left = plan - spent;
  const lead = check.tone === "ahead" ? "Ahead of pace" : "On pace";
  if (left === 0) return { tone: "plain", text: `${lead}: the plan is all spent` };
  const rest = daysLeft === 1 ? `${money(left)} left for today, the last day` : perDay(left, daysLeft) ? `${money(left)} left, about ${perDay(left, daysLeft)} a day for the rest of the month` : `${money(left)} left for the rest of the month`;
  return { tone: "plain", text: `${lead}: ${rest}` };
}

function moved(label, cents, up, down) {
  if (cents === 0) return `${label} unchanged`;
  if (Math.abs(cents) < 100) return `${label} about the same`;
  return `${label} ${cents > 0 ? up : down} ${dollars(Math.abs(cents))}`;
}

/**
 * Accounts: debt and net worth now against the first recorded day of balance history (the daily snapshot
 * behind Overview's cards). Only recorded history counts: no first day before today, no line.
 * @param {{ netWorthCents: number, debtCents: number }} totals today's figures, as the headline shows them
 * @param {{ date: string, netWorthCents: number, debtCents: number } | null} first the first recorded day
 */
export function accountsVerdict(totals, first, today) {
  if (!totals || !first || !dated(first.date) || !dated(today) || first.date >= today) return null;
  const nowWorth = int(totals.netWorthCents);
  const nowDebt = int(totals.debtCents);
  const thenWorth = int(first.netWorthCents);
  const thenDebt = int(first.debtCents);
  if (nowWorth == null || thenWorth == null) return null;
  const worth = nowWorth - thenWorth;
  const parts = [];
  const hasDebt = nowDebt != null && thenDebt != null && (nowDebt !== 0 || thenDebt !== 0);
  const debt = hasDebt ? nowDebt - thenDebt : 0;
  if (hasDebt) parts.push(moved("Debt", debt, "up", "down"));
  parts.push(moved(hasDebt ? "net worth" : "Net worth", worth, "up", "down"));
  // Good news only when net worth rose and debt did not.
  const good = Math.round(worth / 100) > 0 && Math.round(debt / 100) <= 0;
  return { tone: good ? "gain" : "plain", text: `${parts.join(", ")} since ${shortDay(first.date, today)}` };
}

/**
 * Bills: what autopays in the next 7 days (today and the six after), from the same next-autopay dates the rows
 * show. No bills at all, no line (the empty state speaks).
 */
export function billsVerdict(bills, today) {
  const list = (Array.isArray(bills) ? bills : []).filter(Boolean);
  if (!dated(today)) return null;
  const live = list.filter((bill) => !billDone(bill, today));
  if (!live.length) return null;
  const last = addDays(today, BILLS_AHEAD_DAYS - 1);
  const soon = live.filter((bill) => {
    const next = nextAutopay(bill, today);
    return next && next >= today && next <= last;
  });
  if (!soon.length) return { tone: "plain", text: `Nothing autopays in the next ${BILLS_AHEAD_DAYS} days` };
  const total = soon.reduce((sum, bill) => sum + (Number.isInteger(bill.amountCents) ? Math.abs(bill.amountCents) : 0), 0);
  const count = soon.length === 1 ? "1 bill" : `${soon.length} bills`;
  return { tone: "plain", text: `${money(total)} autopays in the next ${BILLS_AHEAD_DAYS} days, ${count}` };
}

/** Whole monthly contributions left before a target date: Nov 10 → Aug 1 is 8 (Dec 10 … Jul 10). */
export function monthsLeft(today, target) {
  if (!dated(today) || !dated(target)) return null;
  const [y, m, d] = today.split("-").map(Number);
  const [ty, tm, td] = target.split("-").map(Number);
  return Math.max(0, (ty - y) * 12 + (tm - m) - (td < d ? 1 : 0));
}

/**
 * One goal, judged from the data that exists: on track when saved + monthly × months left ≥ target.
 * A goal without a target, a target date, or a monthly amount (unless it is already reached) can't be judged:
 * null, so it counts neither way. Paused and inactive goals count nowhere.
 */
export function goalOnTrack(goal, today) {
  if (!goal || goalIsHidden(goal)) return null;
  const target = int(goal.targetCents);
  const saved = int(goal.savedCents) ?? 0;
  const monthly = int(goal.monthlyCents) ?? 0;
  if (!target || target <= 0 || !dated(goal.targetDate) || !dated(today)) return null;
  if (saved >= target) return true;
  if (monthly <= 0) return null;
  return saved + monthly * monthsLeft(today, goal.targetDate) >= target;
}

/** Goals: "On track for 3 of 4 · NYC move is behind". None can be judged, no line. */
export function goalsVerdict(goals, today) {
  const active = (Array.isArray(goals) ? goals : []).filter((goal) => goal && !goalIsHidden(goal));
  const judged = active.map((goal) => ({ goal, ok: goalOnTrack(goal, today) })).filter((row) => row.ok != null);
  if (!judged.length) return null;
  const behind = judged.filter((row) => !row.ok).map((row) => String(row.goal.name || "A goal"));
  const onTrack = judged.length - behind.length;
  // When some goals can't be judged, say which ones count: those with a date (and a monthly amount, when a dated goal lacks one).
  const left = active.filter((goal) => goalOnTrack(goal, today) == null);
  const scope = !left.length ? "" : left.some((goal) => dated(goal.targetDate)) ? " with a date and amount" : " with a date";
  if (judged.length === 1) return { tone: "plain", text: `${judged[0].goal.name || "Your goal"} is ${behind.length ? "behind" : "on track"}` };
  const all = judged.length === 2 ? "both" : `all ${judged.length}`;
  if (!behind.length) return { tone: "plain", text: `On track for ${all} goals${scope}` };
  if (!onTrack) return { tone: "plain", text: `Behind on ${all} goals${scope}` };
  const named =
    behind.length === 1 ? `${behind[0]} is behind` : behind.length === 2 ? `${behind[0]} and ${behind[1]} are behind` : `${behind[0]} and ${behind.length - 1} more are behind`;
  return { tone: "plain", text: `On track for ${onTrack} of ${judged.length}${scope} · ${named}` };
}
