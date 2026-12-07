/**
 * History by name (Dec 7): every transaction under one name, with one lead figure and a monthly chart.
 *
 * Matching rule: rows match on the name Joe sees (renames applied), trimmed, inner spaces collapsed, case
 * ignored (nameKey in finance.mjs). "Corner Cafe" and " corner  CAFE " are one name; nothing fuzzier.
 *
 * Figures come from recorded rows only. The lead is spent over the last 12 months: this month plus the 11
 * before it, in America/Detroit (row dates are already Detroit days). It uses spendCents, so an excluded row
 * adds nothing, and a hidden bucket stays out as everywhere else; both stay listed. Income and transfers are
 * not spending. A month with no spending shows as zero in the chart; nothing is invented.
 */
import { countsInTotals, spendCents } from "./finance.mjs";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const HISTORY_MONTHS = 12;

function isYmd(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

/** "2026-11" shifted by a number of months. */
export function shiftMonth(key, delta) {
  const index = Number(key.slice(0, 4)) * 12 + (Number(key.slice(5, 7)) - 1) + delta;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

export function monthLabel(key, long = false) {
  const name = MONTHS[Number(key.slice(5, 7)) - 1] || key;
  return long ? `${name} ${key.slice(0, 4)}` : name;
}

export function historyView(rows, hidden = new Set(), today = "") {
  const skip = hidden instanceof Set ? hidden : new Set();
  const list = (Array.isArray(rows) ? rows : []).filter((row) => row && typeof row.id === "string" && isYmd(row.date));
  const current = isYmd(today) ? today.slice(0, 7) : list.length ? list[0].date.slice(0, 7) : "";
  const spent = new Map();
  const byMonth = new Map();
  for (const row of list) {
    const key = row.date.slice(0, 7);
    if (!byMonth.has(key)) byMonth.set(key, []);
    byMonth.get(key).push(row);
    if (countsInTotals(row, skip)) spent.set(key, (spent.get(key) || 0) + spendCents(row));
  }
  const chart = [];
  if (current) {
    for (let step = HISTORY_MONTHS - 1; step >= 0; step -= 1) {
      const key = shiftMonth(current, -step);
      chart.push({ key, label: monthLabel(key), spentCents: spent.get(key) || 0 });
    }
  }
  const windowKeys = new Set(chart.map((item) => item.key));
  let leadCents = 0;
  for (const [key, cents] of spent) if (windowKeys.has(key)) leadCents += cents;
  const months = [...byMonth.entries()]
    .sort(([left], [right]) => (left < right ? 1 : left > right ? -1 : 0))
    .map(([key, items]) => ({ key, label: monthLabel(key, true), spentCents: spent.get(key) || 0, rows: items }));
  return { count: list.length, leadCents, chart, maxCents: Math.max(0, ...chart.map((item) => item.spentCents)), months };
}

/** Where a row opens: its week on Transactions, with its panel. */
export function historyRowHref(row, asOf = "") {
  const params = new URLSearchParams();
  if (asOf) params.set("asOf", asOf);
  params.set("week", row.week || row.date);
  params.set("txn", row.id);
  return `/finance/transactions?${params.toString()}`;
}

export function historyHref(name, asOf = "") {
  const params = new URLSearchParams();
  if (asOf) params.set("asOf", asOf);
  params.set("name", name);
  return `/finance/transactions/history?${params.toString()}`;
}
