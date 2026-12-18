/**
 * FY Forecast, "Can I buy it?": a price in, a date out. Pure: it reads figures that are already loaded.
 *
 * The cash basis is the one Safe to spend uses (lib/now.mjs): checking plus wallet only. Savings stay out, and so do
 * bills paid from savings. The line is 30 days of bills and paydays only (forecastCashflow), with no guessed spending,
 * so the answer is a best case for everyday spending and a sure thing for bills.
 *
 * Each day has two figures:
 * - endCents, the balance once the day's bills and paydays have landed;
 * - lowCents, the balance after the day's bills but before its paydays. An autopay can leave before the deposit
 *   lands, so a bill due on payday is never paid with that day's paycheck (the same rule as Safe to spend).
 *
 * Buying on day d takes the price out at the end of that day. It fits when, with the price gone:
 * - day d ends with the set-asides still whole: endCents[d] - price >= setAside;
 * - every later day through day 30 keeps them whole before its paydays: lowCents[k] - price >= setAside.
 * The answer is the first day that fits: 0 is "Yes, today", 1 to 30 is "Wait until", and -1 is "Not within 30 days".
 *
 * Money is whole cents. Days are America/Detroit calendar days as YYYY-MM-DD.
 */
import { forecastCashflow, isCash } from "./forecast.mjs";
import { isSpendable } from "./now.mjs";

export const BUY_DAYS = 30;

function list(value) {
  return Array.isArray(value) ? value.filter(Boolean) : [];
}

function cents(value) {
  return Number.isInteger(value) && value > 0 ? value : 0;
}

/**
 * The 30-day line the answer reads: one point per day, today first (31 points). Accounts outside checking and wallet
 * are dropped before the forecast runs, so a bill or payday tied to savings is listed as not counted.
 */
export function buyLine({ accounts, bills, income, setAsideCents = 0, now = Date.now(), days = BUY_DAYS }) {
  const shown = list(accounts).filter((account) => !isCash(account) || isSpendable(account));
  const forecast = forecastCashflow(shown, bills, now, days, income);
  const aside = cents(setAsideCents);
  if (forecast.empty) return { ...forecast, setAsideCents: aside, points: [] };
  const out = new Map();
  for (const event of forecast.events) {
    if (event.amountCents < 0) out.set(event.date, (out.get(event.date) || 0) + event.amountCents);
  }
  let before = forecast.startCents;
  const points = forecast.daily.map((day) => {
    const lowCents = before + (out.get(day.date) || 0);
    before = day.balanceCents;
    return { date: day.date, endCents: day.balanceCents, lowCents: Math.min(lowCents, day.balanceCents) };
  });
  return { ...forecast, setAsideCents: aside, points };
}

/** The first day (0 to 30) a purchase of `priceCents` fits, or -1 when it never does inside the line. */
export function firstBuyDay(line, priceCents) {
  const points = list(line && line.points);
  if (!points.length) return -1;
  const price = Number.isInteger(priceCents) && priceCents > 0 ? priceCents : 0;
  const floor = cents(line.setAsideCents);
  // later[d] is the lowest pre-payday balance on any day after d.
  const later = new Array(points.length).fill(Infinity);
  for (let at = points.length - 2; at >= 0; at -= 1) later[at] = Math.min(later[at + 1], points[at + 1].lowCents);
  for (let at = 0; at < points.length; at += 1) {
    if (Math.min(points[at].endCents, later[at]) - price >= floor) return at;
  }
  return -1;
}

/** The most that fits today: what is left over the set-asides at the tightest point from today on. Never below 0. */
export function roomToday(line) {
  const points = list(line && line.points);
  if (!points.length) return 0;
  const tightest = Math.min(points[0].endCents, ...points.slice(1).map((point) => point.lowCents));
  return Math.max(0, tightest - cents(line.setAsideCents));
}

/**
 * Everything the sheet draws for one price: the answer, the line if it were bought today (the design's "If you
 * bought it today"), that line's low point, and whether the set-asides stay whole on it.
 * - answer: "today", "wait" or "never", with `day` (0 to 30, or -1) and `date` (null for never).
 * - shortCents: how far today's purchase falls short of fitting (0 when it fits today).
 * - spareCents: what is left over the set-asides at the low point when bought on the answer day.
 */
export function buyAnswer(line, priceCents) {
  const points = list(line && line.points);
  const price = Number.isInteger(priceCents) && priceCents > 0 ? priceCents : 0;
  const floor = cents(line && line.setAsideCents);
  const day = firstBuyDay(line, price);
  const answer = day === 0 ? "today" : day > 0 ? "wait" : "never";
  const ends = points.map((point) => point.endCents - price);
  const lows = points.map((point, at) => (at === 0 ? point.endCents : point.lowCents) - price);
  let low = 0;
  lows.forEach((value, at) => {
    if (value < lows[low]) low = at;
  });
  // Unclamped: if today is already under the set-asides, that gap counts toward the shortfall too.
  const tightest = points.length ? Math.min(points[0].endCents, ...points.slice(1).map((point) => point.lowCents)) : 0;
  const room = tightest - floor;
  let spareCents = 0;
  if (day >= 0) {
    const after = points.slice(day).map((point, at) => (at === 0 ? point.endCents : point.lowCents));
    spareCents = Math.min(...after) - price - floor;
  }
  return {
    priceCents: price,
    answer,
    day,
    date: day >= 0 && points[day] ? points[day].date : null,
    shortCents: answer === "today" ? 0 : Math.max(0, price - room),
    spareCents,
    covered: lows.every((value) => value >= floor),
    ends,
    lows,
    low: points.length ? { at: low, date: points[low].date, cents: lows[low] } : null,
  };
}

/** The slider's top: the highest balance on the line, at least $500, rounded up to $50. */
export function priceMax(line) {
  const points = list(line && line.points);
  const top = Math.max(50_000, ...points.map((point) => point.endCents));
  return Math.ceil(top / 5_000) * 5_000;
}

/** A typed price as whole cents: "420", "$1,200.50". Empty is 0. Anything else is null, so the last good price stays. */
export function priceFromInput(value) {
  const text = String(value ?? "").trim().replace(/[$,\s]/g, "");
  if (!text) return 0;
  if (!/^\d+(\.\d{0,2})?$/.test(text)) return null;
  const [whole, frac = ""] = text.split(".");
  const total = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  return Number.isSafeInteger(total) && total <= 100_000_000 ? total : null;
}
