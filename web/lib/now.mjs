/**
 * FV Finance Now: the pure logic behind the Now screen (components/FinanceNow.tsx). The overview answer carries the
 * result as `now` when asked with `?now=1` (lib/api.mjs), so the screen makes one request.
 *
 * Safe to spend = cash - bills due before the next paycheck - set-asides.
 * - Cash is checking plus wallet only (account types "checking" and "cash"), among the accounts the forecast counts
 *   as cash (open, counted, Banking). Savings stay out: goal money sits there (Joe, Dec 18).
 * - The next paycheck is the earliest upcoming date of any recurring income with an amount. A payday today has
 *   landed, so the clock runs to the one after it. With no income, the horizon is 14 days.
 * - Bills are every charge paid from checking or wallet from today through payday, payday included: an autopay can
 *   leave before the deposit lands, so a bill due on payday is counted. Owed items with a due date count the same
 *   way. Bills paid from savings or a card are not counted, as in the forecast.
 * - Per day is safe divided by the days to payday, rounded down to whole cents. Below zero there is no per-day figure.
 *
 * Money is whole cents. Days are America/Detroit calendar days as YYYY-MM-DD.
 */
import { addDays, detroitYmd } from "./bills.mjs";
import { nextAutopay } from "./bills-view.mjs";
import { checkinItems, daysBetween } from "./checkin.mjs";
import { charges, forecastCashflow, isCash } from "./forecast.mjs";

export const NO_INCOME_DAYS = 14;
export const STRIP_DAYS = 8;
export const MAX_STRIP_DAYS = 15;
export const RUNWAY_DAYS = 30;
export const SPENDABLE_TYPES = ["checking", "cash"];

const WEEKDAY_LETTERS = ["S", "M", "T", "W", "T", "F", "S"];

function dated(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function list(value) {
  return Array.isArray(value) ? value.filter(Boolean) : [];
}

/** Checking or wallet cash that the forecast counts as cash. Savings never count. */
export function isSpendable(account) {
  return isCash(account) && SPENDABLE_TYPES.includes(account.type);
}

/** The cash Safe to spend starts from: checking plus wallet, in whole cents. */
export function spendableCash(accounts) {
  const cash = list(accounts).filter(isSpendable);
  return { cashCents: cash.reduce((sum, account) => sum + account.balanceCents, 0), count: cash.length };
}

/**
 * The next paycheck after today: the earliest upcoming date of any income with an amount. A payday today has landed,
 * so it looks from tomorrow. Null with no income.
 */
export function nextPayday(income, today) {
  if (!dated(today)) return null;
  const from = addDays(today, 1);
  let best = null;
  for (const item of list(income)) {
    if (!dated(item.nextDate) || !Number.isInteger(item.amountCents) || item.amountCents <= 0) continue;
    const date = nextAutopay({ dueDate: item.nextDate, recurrence: item.recurrence }, from);
    if (!date) continue;
    if (!best || date < best.date || (date === best.date && String(item.name).localeCompare(String(best.name)) < 0)) {
      best = { date, name: String(item.name || ""), amountCents: item.amountCents };
    }
  }
  return best;
}

/** How far Safe to spend looks: to the next payday, or 14 days with no income. */
export function horizon(income, today) {
  const payday = nextPayday(income, today);
  if (payday) return { end: payday.date, days: daysBetween(today, payday.date), payday };
  return { end: addDays(today, NO_INCOME_DAYS), days: NO_INCOME_DAYS, payday: null };
}

/** Bills (and owed items) in a forecast's events from today through `end`, payday included, as positive cents. */
export function billsThrough(events, end) {
  return list(events)
    .filter((event) => (event.kind === "bill" || event.kind === "owed") && event.date <= end)
    .reduce((sum, event) => sum - event.amountCents, 0);
}

/** Cash minus bills minus set-asides, and what that gives per day. `short` when it is below zero. */
export function safeToSpend({ cashCents = 0, billsCents = 0, setAsideCents = 0, days = NO_INCOME_DAYS }) {
  const safeCents = cashCents - billsCents - setAsideCents;
  const span = Math.max(1, days);
  return { safeCents, perDayCents: safeCents > 0 ? Math.floor(safeCents / span) : 0, short: safeCents < 0 };
}

function weekday(ymd) {
  const [year, month, day] = ymd.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

/**
 * The calendar strip: eight days from today, each with its bills (a dot each) and paydays (a triangle). Every bill
 * shows, whatever account pays it; one with no amount shows with a null amount.
 */
export function calendarDays(today, bills, income, count = STRIP_DAYS) {
  if (!dated(today)) return [];
  const end = addDays(today, count - 1);
  const byDate = new Map();
  const add = (date, event) => {
    if (!byDate.has(date)) byDate.set(date, []);
    byDate.get(date).push(event);
  };
  for (const bill of list(bills)) {
    if (!dated(bill.dueDate)) continue;
    const amountCents = Number.isInteger(bill.amountCents) && bill.amountCents > 0 ? bill.amountCents : null;
    for (const date of charges(bill, today, end)) add(date, { kind: "bill", name: String(bill.name || "Bill"), amountCents, id: bill.id });
  }
  for (const item of list(income)) {
    if (!dated(item.nextDate) || !Number.isInteger(item.amountCents) || item.amountCents <= 0) continue;
    for (const date of charges({ dueDate: item.nextDate, recurrence: item.recurrence }, today, end)) add(date, { kind: "payday", name: String(item.name || "Payday"), amountCents: item.amountCents, id: item.id });
  }
  return Array.from({ length: count }, (_, at) => {
    const date = addDays(today, at);
    const events = (byDate.get(date) || []).sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "payday" ? 1 : -1) || (b.amountCents || 0) - (a.amountCents || 0) || a.name.localeCompare(b.name));
    return { date, day: Number(date.slice(8)), label: at === 0 ? "Now" : WEEKDAY_LETTERS[weekday(date)], events };
  });
}

/** Buckets keep one color everywhere: these by name, the rest take the palette in order, then slate. */
const PALETTE = ["blue", "gold", "cyan", "pink", "violet"];
const KNOWN = { groceries: "blue", "dining-out": "gold", dining: "gold", gas: "cyan", transport: "cyan", fun: "pink", shopping: "violet" };
const SLATE = new Set(["home", "other", "uncategorized"]);
const ICONS = { groceries: "groceries", "dining-out": "dining", dining: "dining", gas: "transport", transport: "transport", fun: "sun", shopping: "shopping", subscriptions: "subscriptions", utilities: "utilities", school: "pencil", "health-fitness": "check" };

/** The data color for each bucket slug, in the order given (the categories' own order, so it is stable). */
export function bucketColors(slugs) {
  const out = {};
  const taken = new Set(slugs.map((slug) => KNOWN[slug]).filter(Boolean));
  const free = PALETTE.filter((name) => !taken.has(name));
  for (const slug of slugs) {
    if (SLATE.has(slug)) out[slug] = "slate";
    else if (KNOWN[slug]) out[slug] = KNOWN[slug];
    else out[slug] = free.shift() || "slate";
  }
  return out;
}

/** A bucket's icon from the app's own set. */
export function bucketIcon(slug) {
  return ICONS[slug] || "list";
}

/**
 * This week's capped buckets as FillTiles: left of the cap, how full, and over when past it. Colors are given over
 * every bucket in the categories' order, capped or not, so a bucket keeps its color when another one's cap changes.
 */
export function bucketTiles(caps) {
  const all = list(caps).filter((cap) => cap.slug);
  const colors = bucketColors(all.map((cap) => cap.slug));
  const capped = all.filter((cap) => Number.isInteger(cap.capCents) && cap.capCents > 0);
  return capped.map((cap) => {
    const spentCents = Number.isInteger(cap.spentCents) ? cap.spentCents : 0;
    const leftCents = cap.capCents - spentCents;
    return {
      slug: cap.slug,
      name: String(cap.name || cap.slug),
      icon: bucketIcon(cap.slug),
      color: `var(--data-${colors[cap.slug]})`,
      spentCents,
      capCents: cap.capCents,
      leftCents,
      pct: Math.max(0, Math.min(100, (spentCents / cap.capCents) * 100)),
      over: leftCents < 0,
    };
  });
}

/**
 * The 30-day runway from a forecast: the balance at the end of each day (31 points, today first), the low point,
 * and the days with a payday or a bill. `big` marks the largest bill in the window.
 */
export function runway(forecast) {
  const daily = list(forecast && forecast.daily).slice(0, RUNWAY_DAYS + 1);
  if (!daily.length) return null;
  const index = new Map(daily.map((point, at) => [point.date, at]));
  const points = daily.map((point) => point.balanceCents);
  let low = 0;
  points.forEach((cents, at) => {
    if (cents < points[low]) low = at;
  });
  const paydays = [];
  const bills = [];
  for (const event of list(forecast.events)) {
    const at = index.get(event.date);
    if (at == null) continue;
    if (event.kind === "income") paydays.push(at);
    else bills.push({ at, cents: -event.amountCents });
  }
  const biggest = bills.reduce((max, bill) => Math.max(max, bill.cents), 0);
  const billDays = [...new Set(bills.map((bill) => bill.at))].map((at) => ({ at, big: bills.some((bill) => bill.at === at && bill.cents === biggest && biggest > 0) }));
  return { start: daily[0].date, points, low: { at: low, date: daily[low].date, cents: points[low] }, paydays: [...new Set(paydays)], bills: billDays };
}

/**
 * The one next move: the check-in's most urgent item (a bucket over its cap, a bill due within three days, balances a
 * week old), or null. Sorting is its own card, so it is never the next move.
 */
export function nextMove({ today, caps, bills, accounts }) {
  const [item] = checkinItems({ today, caps, bills, accounts, reviewCount: null });
  if (!item) return null;
  return { kind: item.kind, title: item.title, why: item.why, action: item.action, billId: item.billId || null, warn: item.tone === "warn" };
}

/**
 * Everything the Now screen shows, from the reads the overview already makes plus accounts, bills, income, the
 * set-aside total and the review count.
 */
export function nowSnapshot({ accounts, bills, income, setAsideCents = 0, caps = [], reviewCount = null, now = Date.now() }) {
  const today = detroitYmd(now);
  const reach = horizon(income, today);
  const cash = spendableCash(accounts);
  // The forecast runs on checking and wallet only (savings dropped), so its bills are the ones that leave that cash.
  const shown = list(accounts).filter((account) => !isCash(account) || isSpendable(account));
  const forecast = forecastCashflow(shown, bills, now, Math.max(RUNWAY_DAYS, reach.days), income);
  const billsCents = forecast.empty ? 0 : billsThrough(forecast.events, reach.end);
  const held = Number.isInteger(setAsideCents) && setAsideCents > 0 ? setAsideCents : 0;
  const safe = safeToSpend({ cashCents: cash.cashCents, billsCents, setAsideCents: held, days: reach.days });
  const stale = list(accounts).filter((account) => isSpendable(account) && account.stale);
  return {
    today,
    empty: cash.count === 0,
    cashCents: cash.cashCents,
    billsCents,
    setAsideCents: held,
    ...safe,
    days: reach.days,
    payday: reach.payday ? reach.payday.date : null,
    paydayName: reach.payday ? reach.payday.name : null,
    stale: stale.length > 0,
    // Today through payday, so payday is always on the strip: eight days at least, two weeks and a day at most.
    calendar: calendarDays(today, bills, income, Math.min(MAX_STRIP_DAYS, Math.max(STRIP_DAYS, reach.days + 1))),
    runway: forecast.empty ? null : runway(forecast),
    move: nextMove({ today, caps, bills, accounts }),
    reviewCount: Number.isInteger(reviewCount) && reviewCount > 0 ? reviewCount : 0,
  };
}
