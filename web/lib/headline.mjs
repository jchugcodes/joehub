/**
 * Overview's swipeable headline (FM): five figures, each with a dated series and a change line.
 *
 * Definitions, from the account roll-up (hidden and closed accounts stay out, as in rollUpAccounts):
 * - Cash = checking + savings + cash balances (the Banking group).
 * - Debt = credit card + loan + installment + student + owed balances, a positive amount owed (the Loans, Cards and Owed groups).
 * - Net worth = every other balance (assets) − debt. Cash is part of assets; investments are the rest.
 *
 * Net worth, cash and debt history comes only from the daily balance snapshot (one per America/Detroit day,
 * written on the first Overview read of the day). Spent this month and income come from transactions.
 * Nothing here invents a point: a day with no record has no point.
 */
import { accountGroup, accountInRollup, addDays, countsInTotals, detroitYmd, effective, hasNetWorthHistory, hiddenSlugSet, isLiabilityType, money, periodChange, spendCents } from "./finance.mjs";
import { excludedGroupCount } from "./account-groups.mjs";
import { showNetWorthChart } from "./live-pages.mjs";

export const HEADLINE_METRICS = [
  { key: "netWorth", label: "Net worth" },
  { key: "cash", label: "Cash" },
  { key: "debt", label: "Debt" },
  { key: "spent", label: "Spent this month" },
  { key: "income", label: "Income this month" },
];

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const FIELD = { netWorth: "netWorthCents", cash: "cashCents", debt: "debtCents" };
const YMD = /^\d{4}-\d{2}-\d{2}$/;
// A long daily history is thinned to about this many points; the first and last always stay.
const MAX_POINTS = 180;

/** Cash, debt and net worth from the roll-up. Net worth = assets − debt, the same as rollUpAccounts. */
export function balanceTotals(accounts) {
  let assetsCents = 0;
  let cashCents = 0;
  let debtCents = 0;
  for (const account of Array.isArray(accounts) ? accounts : []) {
    if (!accountInRollup(account)) continue;
    const cents = Number(account.balanceCents) || 0;
    const group = accountGroup(account.type);
    if (isLiabilityType(account.type)) debtCents += cents;
    else {
      assetsCents += cents;
      if (group === "Banking") cashCents += cents;
    }
  }
  return { assetsCents, cashCents, debtCents, netWorthCents: assetsCents - debtCents };
}

/** Today's snapshot row, or null when there are no accounts to roll up. */
export function balanceSnapshot(accounts, clock) {
  if (!Array.isArray(accounts) || !accounts.length) return null;
  const totals = balanceTotals(accounts);
  return { date: detroitYmd(clock), netWorthCents: totals.netWorthCents, cashCents: totals.cashCents, debtCents: totals.debtCents };
}

/** Keep only well-formed rows, one per date, oldest first. */
export function cleanHistory(rows) {
  const byDate = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || !YMD.test(String(row.date))) continue;
    if (![row.netWorthCents, row.cashCents, row.debtCents].every(Number.isInteger)) continue;
    if (!byDate.has(row.date)) byDate.set(row.date, { date: row.date, netWorthCents: row.netWorthCents, cashCents: row.cashCents, debtCents: row.debtCents });
  }
  return [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
}

/** What today's read needs: the history with today's row, and the row to store if it is not stored yet. */
export function planDailyBalance(history, accounts, clock) {
  const rows = cleanHistory(history);
  const today = balanceSnapshot(accounts, clock);
  if (!today) return { history: rows, live: null, write: null };
  // Today's row follows the figures: it is rewritten whenever they change, so it ends the day on the last read.
  // Only today's own row is ever written; past days are never touched.
  const stored = rows.find((row) => row.date === today.date);
  if (stored && stored.netWorthCents === today.netWorthCents && stored.cashCents === today.cashCents && stored.debtCents === today.debtCents) {
    return { history: rows, live: today, write: null };
  }
  return { history: cleanHistory([...rows.filter((row) => row.date !== today.date), today]), live: today, write: today };
}

/**
 * Write today's snapshot when it is new or its figures changed. `history` is what the store already holds; `writeOnce` stores (or replaces) today's
 * one row and must be safe to repeat. A failed write is swallowed without logging: the read never fails for it,
 * and the next read tries again. Returns the history including today's row.
 */
export async function ensureDailyBalance(history, accounts, clock, writeOnce) {
  const plan = planDailyBalance(history, accounts, clock);
  let wrote = false;
  if (plan.write) {
    try {
      await writeOnce(plan.write);
      wrote = true;
    } catch {
      /* best-effort: never fail the Overview read, never log balances */
    }
  }
  return { history: plan.history, live: plan.live, wrote };
}

/**
 * Add the headline cards to an Overview result. Reading the stored history is best-effort too: if it fails,
 * the cards still show today's figures (with no chart), and the write only ever touches today's own row.
 */
export async function withHeadline(result, { txns, now, range, categories, accounts, netWorthCents, clock = Date.now(), readHistory, writeOnce }) {
  if (!result || result.status !== 200 || !result.body) return result;
  // The days this read needs: the range (with a month before it, for a sparse start) through today's real date.
  const asOfDay = detroitYmd(now);
  const clockDay = detroitYmd(clock);
  const from = rangeStart(asOfDay, ["1W", "1M", "YTD", "1Y", "All"].includes(range) ? range : "YTD");
  const window = { start: from ? addDays(from, -31) : "", end: clockDay > asOfDay ? clockDay : asOfDay };
  let stored = [];
  try {
    stored = await readHistory(window);
  } catch {
    stored = [];
  }
  const ensured = await ensureDailyBalance(stored, accounts, clock, writeOnce);
  result.body.metrics = headlineMetrics({ txns, now, range, categories, accounts, history: ensured.history, live: ensured.live, netWorthCents, chart: result.body.chart });
  return result;
}

function shortDay(ymd) {
  return `${MONTHS[Number(ymd.slice(5, 7)) - 1]} ${Number(ymd.slice(8))}`;
}

function monthLabel(key, today) {
  const name = MONTHS[Number(key.slice(5, 7)) - 1];
  if (key === today.slice(0, 7)) return `${name} 1–${Number(today.slice(8))}`;
  return key.slice(0, 4) === today.slice(0, 4) ? name : `${name} ${key.slice(0, 4)}`;
}

/** The first day a range covers. All has no start. */
export function rangeStart(today, range) {
  if (range === "1W") return addDays(today, -6);
  if (range === "1M") return addDays(today, -29);
  if (range === "YTD") return `${today.slice(0, 4)}-01-01`;
  if (range === "1Y") return addDays(today, -364);
  return "";
}

function thin(points) {
  if (points.length <= MAX_POINTS) return points;
  const step = Math.ceil(points.length / MAX_POINTS);
  const kept = points.filter((_, index) => index % step === 0);
  if (kept[kept.length - 1] !== points[points.length - 1]) kept.push(points[points.length - 1]);
  return kept;
}

/** How each period reads in the change line. */
export const PERIOD_LABEL = { "1W": "past week", "1M": "past month", YTD: "year to date", "1Y": "past year", All: "all time" };

/**
 * The change line's text: the amount, then the percent in brackets when it means something. Signs are real
 * (a fall is "−"), whatever the color says. The percent is measured against the size of the start, so a negative
 * start that improves reads as a gain, and it is left out when:
 * - the start is 0 (nothing to divide by);
 * - the signs differ or the start is under 10% of the end (periodChange's rule: a tiny or flipped start makes a
 *   meaningless percent), for balances and flows alike;
 * - the percent would be beyond ±999%;
 * `percent: false` leaves it out whatever the start (a like-for-like comparison is not possible).
 * It rounds to one decimal; a move too small to show reads "0.0%" with no sign.
 */
export function changeText(startCents, endCents, { percent = true } = {}) {
  const start = Number(startCents);
  const end = Number(endCents);
  const delta = end - start;
  const amount = delta > 0 ? `+${money(delta, true)}` : money(delta, true);
  if (!percent || start === 0 || periodChange(start, end).hidePercent) return amount;
  const tenths = Math.round((Math.abs(delta) / Math.abs(start)) * 1000);
  if (tenths > 9990) return amount;
  const sign = tenths === 0 ? "" : delta < 0 ? "−" : "+";
  return `${amount} (${sign}${(tenths / 10).toFixed(1)}%)`;
}

/** "past month" when the recorded line starts on the period's first day, else "since Dec 2": the first recorded day. */
export function periodLabel(range, firstDate, today) {
  const start = rangeStart(today, range);
  if (!firstDate || !start || firstDate !== start) return `since ${shortDay(firstDate)}`;
  return PERIOD_LABEL[range];
}

/** Which way is good: up for net worth, cash and income; down for debt and spending. */
const GOOD_WHEN_UP = { netWorth: true, cash: true, debt: false, spent: false, income: true };
// A move the wrong way is only an alarm (warn red) where it is genuinely bad. Less cash or less income
// so far this month is often just timing (a card paid off, a paycheck not in yet), so it stays muted.
const ALARMING = new Set(["netWorth", "debt", "spent"]);

/** good → gain green, bad → warn red, neutral and flat → muted. Colored by direction, not by sign. */
export function changeTone(metric, deltaCents) {
  const delta = Number(deltaCents) || 0;
  if (!delta) return "flat";
  if ((delta > 0) === GOOD_WHEN_UP[metric]) return "good";
  return ALARMING.has(metric) ? "bad" : "neutral";
}

/**
 * The daily series for net worth, cash or debt. Days after `today` (an asOf in the past) are left out.
 * The live figure replaces the stored row for its own day, so the line always ends at the headline number.
 * A range with fewer than two days borrows the last recorded day before it, so a gap never hides the line.
 */
export function balanceSeries(history, metric, today, range, live = null) {
  const field = FIELD[metric];
  const rows = cleanHistory(history).filter((row) => row.date <= today && (!live || row.date !== live.date));
  if (live && live.date <= today) rows.push(live);
  const all = rows.map((row) => ({ date: row.date, cents: row[field], label: shortDay(row.date) }));
  const historyStart = all.length ? all[0].date : live ? live.date : today;
  const start = rangeStart(today, range);
  let points = start ? all.filter((point) => point.date >= start) : all;
  if (points.length < 2 && all.length >= 2) {
    const before = all.filter((point) => point.date < (start || "")).pop();
    if (before) points = [before, ...points];
  }
  points = thin(points);
  const enough = points.length >= 2;
  const delta = enough ? points[points.length - 1].cents - points[0].cents : 0;
  return {
    points: enough ? points : [],
    historyStart,
    history: all.length >= 2,
    change: enough
      ? { text: changeText(points[0].cents, points[points.length - 1].cents), deltaCents: delta, tone: changeTone(metric, delta), label: periodLabel(range, points[0].date, today) }
      : null,
  };
}

function dailyAmounts(txns, metric, categories) {
  const hidden = hiddenSlugSet(categories);
  const days = new Map();
  const months = new Set();
  let first = "";
  for (const row of (Array.isArray(txns) ? txns : []).map(effective)) {
    if (!row.date || !YMD.test(row.date)) continue;
    if (!first || row.date < first) first = row.date;
    months.add(row.date.slice(0, 7));
    let cents = 0;
    if (metric === "income") cents = row.type === "income" ? Math.abs(Number(row.amountCents) || 0) : 0;
    else if (countsInTotals(row, hidden)) cents = spendCents(row);
    if (cents) days.set(row.date, (days.get(row.date) || 0) + cents);
  }
  return { days, first, months };
}

function sumBetween(days, start, end) {
  let total = 0;
  for (const [date, cents] of days) if (date >= start && date <= end) total += cents;
  return total;
}

function monthEnd(key) {
  const [year, month] = key.split("-").map(Number);
  return `${key}-${String(new Date(Date.UTC(year, month, 0)).getUTCDate()).padStart(2, "0")}`;
}

function previousMonthKey(key) {
  const [year, month] = key.split("-").map(Number);
  return month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, "0")}`;
}

/** Month-to-date total on `date`: what the card's number would have said that day. */
function monthToDate(days, date) {
  return sumBetween(days, `${date.slice(0, 7)}-01`, date);
}

/**
 * Spent this month or income this month, as a series (FP). The value on a day is that month's total up to that
 * day, the same figure the card shows today. The line is always this month, daily from the 1st (or the first
 * record) through today, and `compare` is last month's running total for every day of last month, drawn faintly
 * behind it, when last month has recorded transactions. The period pills don't apply to flows: `range` is
 * accepted and ignored. Nothing before the first recorded transaction is drawn.
 * The change line compares this month so far with last month through the same day, when last month is recorded.
 */
export function flowSeries(txns, metric, today, range, categories) {
  void range;
  const { days, first, months } = dailyAmounts(txns, metric, categories);
  const valueCents = monthToDate(days, today);
  const current = today.slice(0, 7);
  let points = [];
  if (first && first <= today) {
    let day = `${current}-01`;
    if (day < first) day = first;
    for (; day <= today; day = addDays(day, 1)) points.push({ date: day, cents: monthToDate(days, day), label: shortDay(day) });
  }
  const lastKey = previousMonthKey(current);
  let compare = [];
  if (first && months.has(lastKey)) {
    let day = `${lastKey}-01`;
    if (day < first) day = first;
    for (const end = monthEnd(lastKey); day <= end; day = addDays(day, 1)) compare.push({ date: day, cents: monthToDate(days, day), label: shortDay(day) });
  }
  if (compare.length < 2) compare = [];
  // On the 1st, this month is one point: last month's line still draws, with today's dot at its start.
  if (points.length < 2 && !compare.length) points = [];
  // Last month through the same day (capped at its last day), only when last month has recorded transactions.
  const lastStart = `${lastKey}-01`;
  let change = null;
  if (months.has(lastKey)) {
    const lastEnd = monthEnd(lastKey);
    const sameDay = `${lastKey}-${today.slice(8)}`;
    const through = sameDay > lastEnd ? lastEnd : sameDay;
    // Records that begin partway through last month are compared from their first day, named in the label, and
    // get no percent (it would not be like for like). Records that begin after the comparison window have nothing to compare.
    const from = first > lastStart ? first : lastStart;
    if (from <= through) {
      const before = sumBetween(days, from, through);
      const delta = valueCents - before;
      const versus = `${MONTHS[Number(lastKey.slice(5, 7)) - 1]} ${Number(from.slice(8))}${from === through ? "" : `–${Number(through.slice(8))}`}`;
      change = {
        text: changeText(before, valueCents, { percent: from === lastStart }),
        deltaCents: delta,
        tone: changeTone(metric, delta),
        versus,
        label: `vs. ${versus}`,
      };
    }
  }
  return { valueCents, points, compare, change, historyStart: first || today, history: points.length >= 2 || (points.length > 0 && compare.length >= 2) };
}

/**
 * The five headline cards for one range. `chart` is the presented legacy net-worth chart: when there is no
 * daily history yet it fills the net worth card, marked `source: "series"`, and the client keeps it behind the
 * same production gate as before (showNetWorthChart), so the seeded preview curve never reaches production.
 */
export function headlineMetrics({ txns, now, range, categories, accounts, history, live, netWorthCents, chart }) {
  const today = detroitYmd(now);
  const chosen = ["1W", "1M", "YTD", "1Y", "All"].includes(range) ? range : "YTD";
  const hasAccounts = Array.isArray(accounts) && accounts.length > 0;
  const totals = hasAccounts ? balanceTotals(accounts) : null;
  const cards = [];
  for (const { key, label } of HEADLINE_METRICS) {
    if (key === "spent" || key === "income") {
      const flow = flowSeries(txns, key, today, chosen, categories);
      cards.push({ key, label, valueCents: flow.valueCents, source: "transactions", points: flow.points, compare: flow.compare, change: flow.change, historyStart: flow.historyStart, history: flow.history });
      continue;
    }
    const value = key === "netWorth" ? (totals ? totals.netWorthCents : netWorthCents ?? null) : totals ? totals[FIELD[key]] : null;
    if (value == null) {
      cards.push({ key, label, valueCents: null, source: "none", points: [], change: null, historyStart: null, history: false });
      continue;
    }
    const series = balanceSeries(history, key, today, chosen, live);
    let card = { key, label, valueCents: value, source: "daily", points: series.points, change: series.change, historyStart: series.historyStart, history: series.history };
    if (key === "netWorth" && !series.points.length && chart && chart.kind === "net-worth" && Array.isArray(chart.points) && chart.points.length >= 2) {
      const values = chart.points;
      const delta = values[values.length - 1] - values[0];
      card = {
        ...card,
        source: "series",
        points: values.map((cents) => ({ date: null, cents, label: "" })),
        change: { text: changeText(values[0], values[values.length - 1]), deltaCents: delta, tone: changeTone(key, delta), label: PERIOD_LABEL[chosen] },
      };
    }
    cards.push(card);
  }
  // Hidden account groups (AE) are out of net worth, cash and debt; the count lets Overview say so.
  const excludedGroups = hasAccounts ? excludedGroupCount(accounts) : 0;
  return { range: chosen, today, cards, ...(excludedGroups ? { excludedGroups } : {}) };
}

/** The quiet note a card shows instead of a chart. */
export function historyNote(card) {
  if (!card || card.valueCents == null) return "Add an account to see this.";
  return card.historyStart ? `History starts ${shortDay(card.historyStart)}` : "";
}

/**
 * What one card draws. A chart needs two recorded points. The legacy net-worth series (`source: "series"`)
 * keeps its production gate: the seeded preview curve is never history, so production shows the note instead.
 */
export function cardView(card, production) {
  if (!card || card.valueCents == null) return { chart: false, change: null, note: historyNote(card) };
  const values = (card.points || []).map((point) => point.cents);
  // Spent and income also draw on the 1st: one point for today over last month's line.
  let chart = values.length >= 2 || (values.length === 1 && (card.compare || []).length >= 2);
  if (card.source === "series") chart = chart && showNetWorthChart(production, hasNetWorthHistory(values));
  const change = card.source === "series" && !chart ? null : card.change || null;
  return { chart, change, note: chart ? "" : historyNote(card) };
}

/** Color role for a change line: gain when it moved the good way, warn when it is genuinely bad, else muted. */
export function toneClass(tone) {
  if (tone === "good") return "text-gain";
  if (tone === "bad") return "text-warn";
  return "text-muted";
}

/**
 * The period pills worth showing (FP). A period that starts on or before the first recorded day draws exactly
 * what All draws, so it is left out; All always stays. With no history yet, every period is listed.
 */
export function visibleRanges(today, historyStart) {
  const ranges = ["1W", "1M", "YTD", "1Y"];
  if (!historyStart || !YMD.test(String(historyStart)) || !YMD.test(String(today))) return [...ranges, "All"];
  return [...ranges.filter((range) => rangeStart(today, range) > historyStart), "All"];
}

/** The pill to mark: the chosen period, or All when the chosen one is hidden because it shows the same line. */
export function shownRange(range, visible) {
  return visible.includes(range) ? range : "All";
}

/** Days in the month of a YYYY-MM-DD date. */
export function daysInMonth(ymd) {
  const [year, month] = String(ymd).slice(0, 7).split("-").map(Number);
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function dayNumber(ymd) {
  const [year, month, day] = String(ymd).split("-").map(Number);
  return Date.UTC(year, month - 1, day) / 86_400_000;
}

/**
 * Where each point sits across the chart, 0 to 1 (FP). Balance lines are spaced by real dates, first point to
 * last, so a missing day is a gap in time rather than a squeezed line. Flow lines (and their comparison) sit on
 * the day of the month, across the longer of the two months, so Dec 9 sits over Nov 9 and the line stops at today.
 * Points without dates (the preview curve) are spaced evenly.
 * @param {Array<{ date: string | null }>} points
 * @param {{ flow?: boolean, compare?: Array<{ date: string | null }> }} [options]
 * @returns {number[]}
 */
export function chartXs(points, { flow = false, compare = [] } = {}) {
  const list = Array.isArray(points) ? points : [];
  if (!list.length) return [];
  if (list.length === 1) return [flow ? 0 : 1];
  if (list.some((point) => !point.date || !YMD.test(point.date))) return list.map((_, index) => index / (list.length - 1));
  if (flow) {
    const span = Math.max(daysInMonth(list[0].date), compare.length && compare[0].date ? daysInMonth(compare[0].date) : 0) - 1 || 1;
    return list.map((point) => (Number(point.date.slice(8)) - 1) / span);
  }
  const start = dayNumber(list[0].date);
  const span = dayNumber(list[list.length - 1].date) - start || 1;
  return list.map((point) => (dayNumber(point.date) - start) / span);
}
