/**
 * FQ: the Finance check-in at the top of Overview. Pure logic only: the month sentence and pace bar, the few
 * things worth doing now, their order, and the dismissed-for-today keys. Everything reads data Overview already
 * has: the month and caps from /api/finance/overview, the bills it reads for its Bills row, and the overview's
 * `checkin` part (asked for with `checkin=1`): each account's stale flag, the same flag Accounts' warn line sums,
 * and the swipe-review queue's count (FI).
 *
 * Dates are America/Detroit calendar days as YYYY-MM-DD strings; the screen passes the overview's `asOf`.
 */
import { staleSummary } from "./accounts-view.mjs";
import { billDay, billsView, nextAutopay } from "./bills-view.mjs";
import { detroitCalendarDate } from "./detroit-date.mjs";

export const MAX_ITEMS = 3;
export const BILL_SOON_DAYS = 3;
export const STALE_DAYS = 7;
export const DISMISS_STORE = "joehub.finance.checkin.dismissed";

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
// Most urgent first: money already over, money about to leave, figures going stale, then tidying up.
const ORDER = ["caps", "bill", "stale", "review"];

function dated(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function dayNumber(ymd) {
  const [year, month, day] = ymd.split("-").map(Number);
  return Math.round(Date.UTC(year, month - 1, day) / 86_400_000);
}

/** Whole days from one calendar day to another (negative when `to` is earlier). */
export function daysBetween(from, to) {
  if (!dated(from) || !dated(to)) return null;
  return dayNumber(to) - dayNumber(from);
}

/** Whole dollars: "$1,430", "−$12". The sentence and lines round once, like Overview's rows. */
export function dollars(cents) {
  const rounded = Math.round(Number(cents) / 100);
  const sign = rounded < 0 ? "−" : "";
  return `${sign}$${Math.abs(rounded).toLocaleString("en-US")}`;
}

/** "Thursday check-in" for a Detroit calendar day. */
export function checkinHeading(today) {
  if (!dated(today)) return "Check-in";
  const [year, month, day] = today.split("-").map(Number);
  return `${WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()]} check-in`;
}

function daysToGo(month) {
  const left = Math.max(0, month.days - month.day);
  if (left === 0) return "on the last day of the month";
  return left === 1 ? "with 1 day to go" : `with ${left} days to go`;
}

/**
 * How the month is going, in one sentence, plus the pace bar's figures.
 * - tone "over": spent more than the plan (the bar turns warn; the sentence stays ink).
 * - tone "ahead": under the plan but spending faster than the month is passing.
 * - tone "pace": at or under the month's pace.
 * - tone "plain": no plan (or the plan is hidden), so no bar.
 * The bar's fill is spent of plan (capped at 100) and its marker is the share of the month gone (day of days).
 */
export function monthCheck(month, planOn = true) {
  const day = Number.isInteger(month && month.day) ? month.day : 1;
  const days = Number.isInteger(month && month.days) && month.days > 0 ? month.days : 30;
  const m = { day: Math.min(day, days), days };
  const spent = Number.isFinite(month && month.spentCents) ? month.spentCents : 0;
  const plan = planOn && month && Number.isInteger(month.planCents) && month.planCents > 0 ? month.planCents : null;
  const tail = daysToGo(m);
  const elapsedPercent = Math.round((m.day / m.days) * 100);
  if (plan == null) {
    return { tone: "plain", text: `You've spent ${dollars(spent)} so far this month, ${tail}.`, bar: null };
  }
  const spentPercent = Math.round((spent / plan) * 100);
  const bar = { spentPercent, fill: Math.max(0, Math.min(100, spentPercent)), elapsedPercent: Math.min(100, elapsedPercent), over: spent > plan };
  if (spent > plan) {
    return { tone: "over", text: `You're over plan this month: ${dollars(spent)} spent of ${dollars(plan)}, ${tail}.`, bar };
  }
  // Compare spent / plan with day / days in whole numbers, so cents never tip it.
  if (spent * m.days > plan * m.day) {
    return { tone: "ahead", text: `You're spending ahead of pace: ${dollars(spent)} of ${dollars(plan)} so far, ${tail}.`, bar };
  }
  return { tone: "pace", text: `You're on pace this month: ${dollars(spent)} spent of ${dollars(plan)}, ${tail}.`, bar };
}

/** "Nov 8" from an ISO timestamp, as a Detroit calendar day. */
function shortDay(iso) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const [, month, day] = detroitCalendarDate(ms).split("-").map(Number);
  return `${MONTHS[month - 1]} ${day}`;
}

function whenLabel(date, today) {
  const gap = daysBetween(today, date);
  if (gap === 0) return "today";
  if (gap === 1) return "tomorrow";
  const [year, month, day] = date.split("-").map(Number);
  return WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
}

function capsItem(caps) {
  const over = (Array.isArray(caps) ? caps : [])
    .filter((cap) => cap && cap.state === "over")
    .map((cap) => ({ cap, overCents: (Number(cap.spentCents) || 0) - (Number(cap.capCents) || 0) }))
    .sort((a, b) => b.overCents - a.overCents);
  if (!over.length) return null;
  const top = over[0];
  return {
    id: "caps",
    kind: "caps",
    tone: "warn",
    icon: "flag",
    title: over.length === 1 ? `${top.cap.name} is over its cap` : `${over.length} buckets are over their caps`,
    why:
      over.length === 1
        ? `${dollars(top.overCents)} over this week's ${dollars(top.cap.capCents)}`
        : `${top.cap.name} is ${dollars(top.overCents)} over, the most this week`,
    action: "View",
    target: "week",
  };
}

function billItem(bills, today, dismissed = []) {
  if (!dated(today)) return null;
  const soon = (Array.isArray(bills) ? bills : [])
    .filter(Boolean)
    .map((bill) => ({ bill, next: nextAutopay(bill, today) }))
    .filter((row) => row.next && (daysBetween(today, row.next) ?? 99) >= 0 && daysBetween(today, row.next) <= BILL_SOON_DAYS)
    .sort((a, b) => a.next.localeCompare(b.next) || String(a.bill.name || "").localeCompare(String(b.bill.name || "")));
  // A dismissed bill only hides itself: the next bill due soon takes its place.
  const open = soon.filter((row) => !isDismissed(dismissed, `bill:${row.bill.id}`, today));
  if (!open.length) return null;
  const first = open[0];
  const amount = Number.isInteger(first.bill.amountCents) ? Math.abs(first.bill.amountCents) : 0;
  const more = open.length - 1;
  return {
    id: `bill:${first.bill.id}`,
    kind: "bill",
    tone: "plain",
    icon: "calendar",
    title: `${first.bill.name} autopays ${whenLabel(first.next, today)}`,
    why: more ? `${dollars(amount)} · ${more} more in the next ${BILL_SOON_DAYS} days` : `${dollars(amount)} · check there is enough`,
    action: "View",
    target: "bill",
    billId: first.bill.id,
  };
}

function staleItem(accounts, today) {
  if (!dated(today)) return null;
  // Accounts' own stale flag (a Ledger balance not from today), narrowed to the ones a week old or more.
  const old = (Array.isArray(accounts) ? accounts : []).filter((account) => {
    if (!account || !account.stale || account.closed) return false;
    const ms = Date.parse(account.balanceAsOf);
    if (!Number.isFinite(ms)) return false;
    return (daysBetween(detroitCalendarDate(ms), today) ?? 0) >= STALE_DAYS;
  });
  const summary = staleSummary(old);
  if (!summary.count) return null;
  return {
    id: "stale",
    kind: "stale",
    tone: "plain",
    icon: "status",
    title: summary.count === 1 ? "Update 1 balance" : `Update ${summary.count} balances`,
    why: summary.since ? `Not updated since ${shortDay(summary.since)}` : "Not updated in over a week",
    action: "Check",
    target: "accounts",
  };
}

function reviewItem(count) {
  if (!Number.isInteger(count) || count <= 0) return null;
  return {
    id: "review",
    kind: "review",
    tone: "plain",
    icon: "swipe",
    title: count === 1 ? "Sort 1 new transaction" : `Sort ${count} new transactions`,
    why: "Swipe: looks good, or fix it",
    action: "Start",
    target: "review",
  };
}

/** The key a dismissal is stored under: the item and the Detroit day, so it comes back tomorrow. */
export function dismissKey(id, today) {
  return `${id}@${today}`;
}

/** Only today's dismissals, from whatever was stored (a bad or old value reads as none). */
export function todaysDismissals(stored, today) {
  const list = Array.isArray(stored) ? stored : [];
  return list.filter((key) => typeof key === "string" && key.endsWith(`@${today}`));
}

export function isDismissed(stored, id, today) {
  return todaysDismissals(stored, today).includes(dismissKey(id, today));
}

/** The list to store after dismissing one item today: today's keys plus this one, earlier days dropped. */
export function dismiss(stored, id, today) {
  const keep = todaysDismissals(stored, today);
  const key = dismissKey(id, today);
  return keep.includes(key) ? keep : [...keep, key];
}

/**
 * The things worth doing now, most urgent first, at most three, without today's dismissals.
 * Inputs a read has not delivered yet can be left out (null): that item is simply not offered.
 * @param {{ today?: string, caps?: any[] | null, bills?: any[] | null, accounts?: any[] | null, reviewCount?: number | null, dismissed?: string[] }} [input]
 */
export function checkinItems({ today, caps = null, bills = null, accounts = null, reviewCount = null, dismissed = [] } = {}) {
  const all = [capsItem(caps), billItem(bills, today, dismissed), staleItem(accounts, today), reviewItem(reviewCount)].filter(Boolean);
  all.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
  return all.filter((item) => !isDismissed(dismissed, item.id, today)).slice(0, MAX_ITEMS);
}

/** With nothing to do: the next thing coming up, the first autopay ("Next up: Rent autopays Jan 1"). */
export function nextUp(bills, today) {
  const view = billsView(Array.isArray(bills) ? bills : [], today);
  if (!view.next) return "Nothing coming up";
  const gap = daysBetween(today, view.next.date);
  const when = gap === 0 ? "today" : gap === 1 ? "tomorrow" : billDay(view.next.date, today);
  return `Next up: ${view.next.bill.name} autopays ${when}`;
}
