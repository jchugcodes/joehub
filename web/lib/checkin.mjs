/**
 * The things worth doing now, most urgent first. FQ built these for the check-in on the old Overview; since FV,
 * Finance Now shows the first one as its next move (lib/now.mjs). Inputs: this week's caps, the bills, each
 * account's stale flag (the same flag Accounts' warn line sums), and the swipe-review queue's count (FI).
 *
 * Dates are America/Detroit calendar days as YYYY-MM-DD strings.
 */
import { staleSummary } from "./accounts-view.mjs";
import { nextAutopay } from "./bills-view.mjs";
import { detroitCalendarDate } from "./detroit-date.mjs";

export const MAX_ITEMS = 3;
export const BILL_SOON_DAYS = 3;
export const STALE_DAYS = 7;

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

/** Whole dollars: "$1,430", "−$12". */
export function dollars(cents) {
  const rounded = Math.round(Number(cents) / 100);
  const sign = rounded < 0 ? "−" : "";
  return `${sign}$${Math.abs(rounded).toLocaleString("en-US")}`;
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

function billItem(bills, today) {
  if (!dated(today)) return null;
  const soon = (Array.isArray(bills) ? bills : [])
    .filter(Boolean)
    .map((bill) => ({ bill, next: nextAutopay(bill, today) }))
    .filter((row) => row.next && (daysBetween(today, row.next) ?? 99) >= 0 && daysBetween(today, row.next) <= BILL_SOON_DAYS)
    .sort((a, b) => a.next.localeCompare(b.next) || String(a.bill.name || "").localeCompare(String(b.bill.name || "")));
  if (!soon.length) return null;
  const first = soon[0];
  const amount = Number.isInteger(first.bill.amountCents) ? Math.abs(first.bill.amountCents) : 0;
  const more = soon.length - 1;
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

/**
 * The things worth doing now, most urgent first, at most three.
 * Inputs a read has not delivered yet can be left out (null): that item is simply not offered.
 * @param {{ today?: string, caps?: any[] | null, bills?: any[] | null, accounts?: any[] | null, reviewCount?: number | null }} [input]
 */
export function checkinItems({ today, caps = null, bills = null, accounts = null, reviewCount = null } = {}) {
  const all = [capsItem(caps), billItem(bills, today), staleItem(accounts, today), reviewItem(reviewCount)].filter(Boolean);
  all.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
  return all.slice(0, MAX_ITEMS);
}
