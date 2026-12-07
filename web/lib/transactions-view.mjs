/**
 * Transactions' calm layout (FO, Dec 7): "what happened?"
 *
 * The screen is one week. Its headline is what was spent that week: every expense and refund, less
 * hidden buckets (they stay out of every total). That is the same figure as Spending's week total
 * ("… spent in all") and Overview's spending for the week, so the screens reconcile. The line under it
 * counts every row (the same count as Overview's Transactions row) and what came in.
 *
 * Rows are grouped by day, newest first. Each row is the name, the amount, and one muted line: what it
 * is (its bucket, Income, Transfer, Uncategorized), with a quiet Corrected when Joe corrected Ledger, and
 * Ledger updated when a later import disagrees with that correction. FN-8 adds a quiet Excluded (the row
 * stays listed but adds nothing to spending; spendCents drops it) and how often it recurs (Monthly, …) when a bill
 * was made from it. The date is the group heading, so it is not repeated on the row.
 */
import { countsInTotals, money, spendCents } from "./finance.mjs";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function isYmd(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function shift(ymd, days) {
  const date = new Date(`${ymd}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** "Today", "Yesterday", or "Mon, Nov 9". */
export function dayLabel(ymd, today = "") {
  if (!isYmd(ymd)) return String(ymd || "");
  if (isYmd(today)) {
    if (ymd === today) return "Today";
    if (ymd === shift(today, -1)) return "Yesterday";
  }
  const date = new Date(`${ymd}T12:00:00Z`);
  return `${DAYS[date.getUTCDay()]}, ${MONTHS[date.getUTCMonth()]} ${date.getUTCDate()}`;
}

/** A Ledger row whose latest import disagrees with Joe's correction. */
export function hasConflict(row) {
  return Boolean(row && row.corrected && row.latest && row.correction && row.original);
}

function hiddenRow(row, hidden) {
  return Boolean(row && row.category && hidden && hidden.has(row.category));
}

/** What the row is, without the date: the server's meta is "Nov 9 · Dining Out". */
function kindOf(row) {
  const parts = String((row && row.meta) || "").split(" · ");
  const kind = parts.length > 1 ? parts.slice(1).join(" · ").trim() : "";
  if (row && row.type === "refund") return kind && kind !== "Refund" ? `Refund · ${kind}` : "Refund";
  if (kind) return kind;
  if (row && row.type === "income") return "Income";
  if (row && row.type === "transfer") return "Transfer";
  return row && row.category ? row.category : "Uncategorized";
}

/** The row's one muted line. */
export function txnLine(row, hidden = new Set()) {
  const parts = [kindOf(row)];
  if (hiddenRow(row, hidden)) parts.push("Hidden");
  if (row && row.excluded === true) parts.push("Excluded");
  if (row && row.recurring) parts.push(row.recurring);
  if (row && row.corrected) parts.push("Corrected");
  if (hasConflict(row)) parts.push("Ledger updated");
  return parts.join(" · ");
}

/** Signed amount as listed: −$12.50 out, +$50.00 in. */
export function txnAmount(cents) {
  const sign = cents < 0 ? "−" : cents > 0 ? "+" : "";
  return `${sign}$${(Math.abs(cents) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function transactionsView(rows, hidden = new Set(), today = "") {
  const list = (Array.isArray(rows) ? rows : []).filter((row) => row && typeof row.id === "string");
  const skip = hidden instanceof Set ? hidden : new Set();
  let spentCents = 0;
  let hiddenCents = 0;
  let inCents = 0;
  for (const row of list) {
    if (countsInTotals(row, skip)) spentCents += spendCents(row);
    else hiddenCents += spendCents(row);
    if (row.type === "income") inCents += row.amountCents;
  }
  const byDay = new Map();
  for (const row of list) {
    const key = isYmd(row.date) ? row.date : "";
    if (!byDay.has(key)) byDay.set(key, []);
    byDay.get(key).push(row);
  }
  const days = [...byDay.entries()]
    .sort(([left], [right]) => (left < right ? 1 : left > right ? -1 : 0))
    .map(([date, items]) => ({ date, label: dayLabel(date, today), rows: items }));
  return { count: list.length, spentCents, inCents, hiddenCents, days };
}

/** The muted line under the headline: the count (as Overview shows it), what came in, and any hidden spending. */
export function transactionsSummary(view) {
  const parts = [`${view.count} ${view.count === 1 ? "transaction" : "transactions"}`];
  if (view.inCents > 0) parts.push(`${money(view.inCents)} in`);
  // A refund alone in a hidden bucket makes this negative; there is nothing left out to name then.
  if (view.hiddenCents > 0) parts.push(`${money(view.hiddenCents)} in hidden buckets, not counted`);
  return parts.join(" · ");
}
