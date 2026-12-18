/**
 * FX Finance Activity: the pure logic behind the Activity tab (components/FinanceTransactions.tsx).
 *
 * "What happened, and is it sorted?"
 * - The screen is the last seven days, ending today (or ending on an earlier day when Joe steps back). The server
 *   answers by calendar week (Monday to Sunday), so a window reads the one or two weeks it touches and keeps only
 *   its seven days.
 * - The week bars are each day's spending: every expense and refund, less excluded rows and hidden buckets, the
 *   same rule as every other spending total. The figure above the bars is their sum, so the total always matches
 *   the bars. A picked day shows that day's bar as the figure.
 * - The list is filtered by the picked day, a bucket chip and the search; they combine, and one tap clears them.
 *   Rows are grouped by day, newest first; each day's total is the spending of its listed rows by the same rule,
 *   so with no bucket or search on it equals that day's bar.
 * - An unsorted row is a Ledger row from the last 30 days Joe has not marked reviewed (the sort deck's queue
 *   rule). Its icon is outlined.
 *
 * Money is whole cents. Days are America/Detroit calendar days as YYYY-MM-DD strings.
 */
import { REVIEW_DAYS, addDays, countsInTotals, isRealYmd, spendCents, weekStart } from "./finance.mjs";

export const WINDOW_DAYS = 7;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function weekday(ymd) {
  const [year, month, day] = ymd.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

function list(value) {
  return Array.isArray(value) ? value.filter((row) => row && typeof row.id === "string") : [];
}

function hiddenSet(hidden) {
  if (hidden instanceof Set) return hidden;
  return new Set(Array.isArray(hidden) ? hidden : []);
}

/**
 * The last day the window shows. An `end` in the URL wins when it is a real day no later than today; an old
 * `week` link shows that week (to its Sunday, or today when the week is still running); otherwise today.
 */
export function windowEnd({ today, end = "", week = "" }) {
  if (!isRealYmd(today)) return "";
  if (isRealYmd(end)) return end < today ? end : today;
  if (isRealYmd(week)) {
    const sunday = addDays(weekStart(week), 6);
    return sunday < today ? sunday : today;
  }
  return today;
}

/** The seven days ending on `end`, oldest first. */
export function windowDates(end) {
  if (!isRealYmd(end)) return [];
  return Array.from({ length: WINDOW_DAYS }, (_, at) => addDays(end, at - (WINDOW_DAYS - 1)));
}

/** The calendar weeks (their Mondays) a window touches, newest first: one or two. */
export function windowWeeks(end) {
  const dates = windowDates(end);
  if (!dates.length) return [];
  const weeks = [weekStart(dates[dates.length - 1]), weekStart(dates[0])];
  return weeks[0] === weeks[1] ? [weeks[0]] : weeks;
}

/** One window from week pages: each row once, only the window's days, newest day first, in the server's order. */
export function windowRows(pages, end) {
  const days = new Set(windowDates(end));
  const seen = new Set();
  const out = [];
  for (const page of Array.isArray(pages) ? pages : []) {
    for (const row of list(page && page.rows)) {
      if (seen.has(row.id) || !days.has(row.date)) continue;
      seen.add(row.id);
      out.push(row);
    }
  }
  return out.map((row, at) => ({ row, at })).sort((a, b) => (a.row.date < b.row.date ? 1 : a.row.date > b.row.date ? -1 : a.at - b.at)).map((item) => item.row);
}

/**
 * A Ledger row Joe has not sorted yet: the same rule as the sort deck's queue (reviewQueue in finance.mjs), so
 * only rows dated within the last REVIEW_DAYS days up to `today`. Without a real `today` nothing is unsorted.
 */
export function isUnsorted(row, today) {
  if (!row || row.source !== "ledger" || row.reviewed === true) return false;
  if (!isRealYmd(today) || !isRealYmd(row.date)) return false;
  return row.date <= today && row.date >= addDays(today, -REVIEW_DAYS);
}

/** What a row adds to the bars and the totals: spending in cents, 0 for income, transfers, excluded and hidden. */
export function rowSpend(row, hidden = new Set()) {
  if (!row || !countsInTotals(row, hiddenSet(hidden))) return 0;
  return spendCents(row);
}

/** Sum of spending over rows, in cents. */
export function spendOf(rows, hidden = new Set()) {
  const skip = hiddenSet(hidden);
  return list(rows).reduce((sum, row) => sum + rowSpend(row, skip), 0);
}

/**
 * The seven bars: each day's spending in cents, its whole-dollar label, the weekday, and
 * which bar is the window's last day ("today" when the window ends today).
 */
export function weekBars(rows, end, hidden = new Set()) {
  const dates = windowDates(end);
  const skip = hiddenSet(hidden);
  const byDay = new Map(dates.map((date) => [date, 0]));
  for (const row of list(rows)) if (byDay.has(row.date)) byDay.set(row.date, byDay.get(row.date) + rowSpend(row, skip));
  const cents = dates.map((date) => byDay.get(date));
  const totalCents = cents.reduce((sum, value) => sum + value, 0);
  const max = Math.max(0, ...cents);
  const bars = dates.map((date, at) => ({
    date,
    cents: cents[at],
    // Each bar rounds on its own, so its label never disagrees with its day's total by more than half a dollar.
    dollars: Math.round(cents[at] / 100),
    day: WEEKDAYS[weekday(date)],
    last: at === dates.length - 1,
    // Height as a share of the tallest bar; a day with nothing (or a refund) still shows a sliver.
    share: max > 0 ? Math.max(0, cents[at]) / max : 0,
  }));
  return { bars, totalCents, totalDollars: Math.round(totalCents / 100) };
}

/** Case and spacing ignored, every word must appear in the name, note, tags or amount (the server's own rule). */
export function matchesQuery(row, q) {
  const key = String(q || "").trim().replace(/\s+/g, " ").toLowerCase();
  if (!key) return true;
  const hay = [row.payee, row.note || "", ...(Array.isArray(row.tags) ? row.tags : []), (Math.abs(row.amountCents) / 100).toFixed(2)]
    .join(" ")
    .replace(/\s+/g, " ")
    .toLowerCase();
  return key.split(" ").every((word) => hay.includes(word));
}

/** Does a row belong to a bucket chip? "uncategorized" is a spending row with no bucket. */
export function inBucket(row, bucket) {
  if (!bucket) return true;
  const spends = row.type === "expense" || row.type === "refund";
  if (bucket === "uncategorized") return spends && !row.category;
  return spends && row.category === bucket;
}

/** The list after the filters: a picked day, a bucket chip and the search words, all at once. */
export function filterRows(rows, { day = "", bucket = "", q = "" } = {}) {
  return list(rows).filter((row) => (!day || row.date === day) && inBucket(row, bucket) && matchesQuery(row, q));
}

/** Is any filter on? */
export function filtersOn({ day = "", bucket = "", q = "" } = {}) {
  return Boolean(day || bucket || String(q || "").trim());
}

/**
 * Rows by day, newest first. Each day carries the spending of its rows (excluded and hidden rows add nothing),
 * what came in, and how many rows are unsorted.
 */
export function groupByDay(rows, hidden = new Set(), today = "") {
  const skip = hiddenSet(hidden);
  const byDay = new Map();
  for (const row of list(rows)) {
    const key = isRealYmd(row.date) ? row.date : "";
    if (!byDay.has(key)) byDay.set(key, []);
    byDay.get(key).push(row);
  }
  return [...byDay.entries()]
    .sort(([left], [right]) => (left < right ? 1 : left > right ? -1 : 0))
    .map(([date, items]) => ({
      date,
      rows: items,
      spentCents: spendOf(items, skip),
      inCents: items.filter((row) => row.type === "income").reduce((sum, row) => sum + row.amountCents, 0),
      unsorted: items.filter((row) => isUnsorted(row, today)).length,
    }));
}

/** "Last 7 days" when the window ends today, else its span ("Nov 3 – Nov 9"). */
export function windowLabel(end, today) {
  if (!isRealYmd(end)) return "";
  if (end === today) return "Last 7 days";
  const dates = windowDates(end);
  return `${shortDay(dates[0])} – ${shortDay(end)}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Nov 9". */
export function shortDay(ymd) {
  if (!isRealYmd(ymd)) return "";
  return `${MONTHS[Number(ymd.slice(5, 7)) - 1]} ${Number(ymd.slice(8))}`;
}

/** The next window after `end`, or "" when it would reach past today (the window then ends today). */
export function laterEnd(end, today) {
  if (!isRealYmd(end) || !isRealYmd(today)) return "";
  const next = addDays(end, WINDOW_DAYS);
  return next < today ? next : "";
}

/** The window before the one ending on `end`. */
export function earlierEnd(end) {
  return isRealYmd(end) ? addDays(end, -WINDOW_DAYS) : "";
}

/** How a row's amount reads on the list: spending as a plain amount, money in with a plus. Cents always. */
export function rowAmount(row) {
  const cents = Number.isInteger(row && row.amountCents) ? row.amountCents : 0;
  const text = `$${(Math.abs(cents) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return cents > 0 ? `+${text}` : text;
}

/** The two bucket slugs the Sort card fans out: the guesses (or buckets) of the first two queued rows. */
export function sortFan(queue) {
  const rows = list(queue).slice(0, 2);
  return rows.map((row) => (row.type === "income" ? "income" : row.guess || row.category || "uncategorized"));
}
