/**
 * AC + SD: set-asides. A set-aside is a named earmark that grows by a fixed amount on every payday of one income
 * entry (income.mjs), and Joe can spend from it. One small JSON list in every store, like income:
 * [{ id, name, perPaydayCents, incomeId, startDate, periodStart, carriedCents, usedCents, incomeRemoved?, createdAt, updatedAt }]
 *
 * Nothing accrues in storage. The held amount is computed on read:
 *   held = max(0, carried + perPayday x (paydays of the income from periodStart through today) - used)
 * - Editing the per-payday amount folds what the old amount earned up to yesterday into `carriedCents` and starts a new
 *   period today, so what was held so far is kept.
 * - Deleting the income folds everything earned so far into `carriedCents` and sets `incomeRemoved`: it stops growing
 *   and keeps what it held. A set-aside whose income is somehow missing is read the same way.
 * - Used can go beyond what was earned; held then floors at 0 and the next paydays pay it back.
 *
 * Available vs set aside: cash (the accounts the forecast counts as cash) minus the sum of the held amounts. Available
 * may be negative. When any cash balance is stale the totals carry `stale` and the oldest stale balance date.
 */
import { addDays, detroitYmd } from "./bills.mjs";
import { nextAutopay } from "./bills-view.mjs";
import { isCash } from "./forecast.mjs";

export const MAX_CENTS = 100_000_000_000;
export const NAME_MAX = 60;
const SET_ASIDE_ID = /^sa-[A-Za-z0-9._:-]{1,70}$/;
const INCOME_ID = /^inc-[A-Za-z0-9._:-]{1,70}$/;
const NOT_HERE = { detail: "That set-aside is not here." };

function fail(detail, field) {
  return { ok: false, detail, field };
}

function validDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function centsOk(value) {
  return Number.isSafeInteger(value) && value >= 0 && value <= MAX_CENTS;
}

function dayNumber(ymd) {
  const [year, month, day] = ymd.split("-").map(Number);
  return Math.round(Date.UTC(year, month - 1, day) / 86_400_000);
}

function plusMonths(ymd, count) {
  const [year, month, day] = ymd.split("-").map(Number);
  const first = new Date(Date.UTC(year, month - 1 + count, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(day, last))).toISOString().slice(0, 10);
}

/**
 * How many paydays of one income fall on or after `from` and on or before `to` (both YYYY-MM-DD). The schedule is the
 * income's stored date stepped by its repeat, in both directions, so a start date before the stored date still counts.
 */
export function paydaysBetween(incomeItem, from, to) {
  if (!incomeItem || !validDate(incomeItem.nextDate) || !validDate(from) || !validDate(to) || from > to) return 0;
  const anchor = incomeItem.nextDate;
  if (incomeItem.recurrence === "weekly" || incomeItem.recurrence === "biweekly") {
    const span = incomeItem.recurrence === "biweekly" ? 14 : 7;
    const first = Math.ceil((dayNumber(from) - dayNumber(anchor)) / span);
    const last = Math.floor((dayNumber(to) - dayNumber(anchor)) / span);
    return Math.max(0, last - first + 1);
  }
  const step = incomeItem.recurrence === "yearly" ? 12 : incomeItem.recurrence === "monthly" ? 1 : 0;
  if (!step) return 0;
  const [ay, am] = anchor.split("-").map(Number);
  const [fy, fm] = from.split("-").map(Number);
  let k = Math.floor(((fy - ay) * 12 + (fm - am)) / step) - 1;
  let count = 0;
  for (let guard = 0; guard < 5000; guard += 1, k += 1) {
    const date = plusMonths(anchor, k * step);
    if (date > to) break;
    if (date >= from) count += 1;
  }
  return count;
}

/** Everything earned so far, before anything spent: carried plus the current period's paydays. */
export function earnedCents(item, incomeItem, today) {
  const carried = Number.isSafeInteger(item.carriedCents) ? item.carriedCents : 0;
  if (item.incomeRemoved || !incomeItem || !validDate(item.periodStart) || item.periodStart > today) return carried;
  return carried + item.perPaydayCents * paydaysBetween(incomeItem, item.periodStart, today);
}

/** What the set-aside holds today: earned minus used, never below 0. */
export function heldCents(item, incomeItem, today) {
  const used = Number.isSafeInteger(item.usedCents) ? item.usedCents : 0;
  return Math.max(0, earnedCents(item, incomeItem, today) - used);
}

function fmt(cents) {
  const text = cents % 100 ? (cents / 100).toFixed(2) : String(cents / 100);
  const [whole, frac] = text.split(".");
  return `$${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${frac ? `.${frac}` : ""}`;
}

function readName(source, fallback) {
  const name = String(source.name != null ? source.name : fallback.name || "").trim();
  if (!name) return fail("Name required.", "name");
  if (name.length > NAME_MAX) return fail(`Keep the name to ${NAME_MAX} characters.`, "name");
  return { ok: true, name };
}

function readDraft(body, incomeList) {
  const source = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  const named = readName(source, {});
  if (!named.ok) return named;
  if (!centsOk(source.perPaydayCents)) return fail("Enter a valid amount.", "perPaydayCents");
  const incomeId = String(source.incomeId || "");
  if (!INCOME_ID.test(incomeId) || !(Array.isArray(incomeList) ? incomeList : []).some((item) => item && item.id === incomeId)) return fail("Choose an income.", "incomeId");
  if (!validDate(source.startDate)) return fail("Enter a valid date.", "startDate");
  return { ok: true, draft: { name: named.name, perPaydayCents: source.perPaydayCents, incomeId, startDate: source.startDate } };
}

/** One set-aside as the screen reads it: the saved fields plus the held amount and the income it follows. */
export function presentSetAside(item, incomeList, now = Date.now()) {
  const today = detroitYmd(now);
  const incomeItem = (Array.isArray(incomeList) ? incomeList : []).find((entry) => entry && entry.id === item.incomeId) || null;
  const removed = Boolean(item.incomeRemoved) || !incomeItem;
  const next = !removed && incomeItem ? nextAutopay({ dueDate: incomeItem.nextDate, recurrence: incomeItem.recurrence }, today) : null;
  return {
    id: item.id,
    name: item.name,
    perPaydayCents: item.perPaydayCents,
    incomeId: item.incomeId,
    incomeName: incomeItem ? incomeItem.name : "",
    incomeRemoved: removed,
    recurrence: incomeItem ? incomeItem.recurrence : "",
    startDate: item.startDate,
    usedCents: item.usedCents,
    heldCents: heldCents(item, incomeItem, today),
    nextPayday: next,
    started: item.startDate <= today,
  };
}

/** The set-asides, the incomes they can follow, and the available vs set aside totals. */
export function setAsideSnapshot(list, incomeList, accounts, now = Date.now()) {
  const today = detroitYmd(now);
  const incomes = Array.isArray(incomeList) ? incomeList : [];
  const items = (Array.isArray(list) ? list : []).slice().sort((a, b) => Number(a.createdAt || 0) - Number(b.createdAt || 0) || String(a.name).localeCompare(String(b.name)));
  const setAsides = items.map((item) => presentSetAside(item, incomes, now));
  return {
    today,
    setAsides,
    incomes: incomes.map((item) => ({ id: item.id, name: item.name, recurrence: item.recurrence })),
    totals: setAsideTotals(setAsides, accounts),
  };
}

/** Cash minus what is set aside. The cash test is the forecast's, so both agree on which accounts are cash. */
export function setAsideTotals(setAsides, accounts) {
  const cash = (Array.isArray(accounts) ? accounts : []).filter(isCash);
  const cashCents = cash.reduce((sum, account) => sum + account.balanceCents, 0);
  const setAsideCents = (Array.isArray(setAsides) ? setAsides : []).reduce((sum, item) => sum + item.heldCents, 0);
  const stale = cash.filter((account) => account.stale);
  const since = stale.map((account) => account.balanceAsOf).filter((value) => typeof value === "string" && value).sort()[0] || null;
  return {
    cashCents,
    setAsideCents,
    availableCents: cashCents - setAsideCents,
    noCash: cash.length === 0,
    stale: stale.length > 0,
    staleSince: since,
    staleAccounts: stale.map((account) => account.name),
  };
}

export function createSetAside(list, incomeList, body, now = Date.now(), seq = 1) {
  const current = Array.isArray(list) ? list : [];
  const parsed = readDraft(body, incomeList);
  if (!parsed.ok) return { status: 400, body: { detail: parsed.detail, field: parsed.field }, setAsides: current };
  let id = `sa-${now}-${seq}`;
  for (let bump = seq; current.some((item) => item.id === id); bump += 1) id = `sa-${now}-${bump + 1}`;
  const item = { id, ...parsed.draft, periodStart: parsed.draft.startDate, carriedCents: 0, usedCents: 0, createdAt: now, updatedAt: now };
  return { status: 201, body: presentSetAside(item, incomeList, now), setAsides: [...current, item] };
}

/**
 * Edit one set-aside: its name, its per-payday amount (a new period from today), and/or `spendCents`, a signed change
 * to what was spent (positive records a spend, negative undoes one). Anything else in the body is ignored.
 */
export function patchSetAside(list, incomeList, id, body, now = Date.now()) {
  const current = Array.isArray(list) ? list : [];
  const index = SET_ASIDE_ID.test(String(id || "")) ? current.findIndex((item) => item.id === id) : -1;
  if (index < 0) return { status: 404, body: NOT_HERE, setAsides: current };
  const source = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  const refuse = (detail, field) => ({ status: 400, body: { detail, field }, setAsides: current });
  const item = current[index];
  const today = detroitYmd(now);
  const incomeItem = (Array.isArray(incomeList) ? incomeList : []).find((entry) => entry && entry.id === item.incomeId) || null;
  const next = { ...item };

  if ("name" in source) {
    const named = readName(source, item);
    if (!named.ok) return refuse(named.detail, named.field);
    next.name = named.name;
  }
  if ("perPaydayCents" in source) {
    if (!centsOk(source.perPaydayCents)) return refuse("Enter a valid amount.", "perPaydayCents");
    if (source.perPaydayCents !== item.perPaydayCents) {
      // What the old amount earned through yesterday stays; the new amount counts from today (or from the start date, if later).
      const through = addDays(today, -1);
      const earned = !item.incomeRemoved && incomeItem && item.periodStart <= through ? item.perPaydayCents * paydaysBetween(incomeItem, item.periodStart, through) : 0;
      next.carriedCents = (Number.isSafeInteger(item.carriedCents) ? item.carriedCents : 0) + earned;
      next.periodStart = item.periodStart > today ? item.periodStart : today;
      next.perPaydayCents = source.perPaydayCents;
    }
  }
  if ("spendCents" in source) {
    const delta = source.spendCents;
    if (!Number.isSafeInteger(delta) || delta === 0 || Math.abs(delta) > MAX_CENTS) return refuse("Enter a valid amount.", "spendCents");
    const held = heldCents(item, incomeItem, today);
    if (delta > held) return refuse(`That is more than is set aside (${fmt(held)})`, "spendCents");
    const used = (Number.isSafeInteger(item.usedCents) ? item.usedCents : 0) + delta;
    if (used < 0) return refuse("That is more than was spent.", "spendCents");
    if (used > MAX_CENTS) return refuse("Enter a valid amount.", "spendCents");
    next.usedCents = used;
  }
  next.updatedAt = now;
  const copy = current.slice();
  copy[index] = next;
  return { status: 200, body: presentSetAside(next, incomeList, now), setAsides: copy };
}

export function deleteSetAside(list, id) {
  const current = Array.isArray(list) ? list : [];
  if (!SET_ASIDE_ID.test(String(id || "")) || !current.some((item) => item.id === id)) return { status: 404, body: NOT_HERE, setAsides: current };
  return { status: 200, body: { deleted: true, id }, setAsides: current.filter((item) => item.id !== id) };
}

/** The income is being deleted: each set-aside that follows it keeps what it earned so far and stops growing. */
export function freezeForIncome(list, incomeItem, now = Date.now()) {
  if (!Array.isArray(list)) return list;
  const current = list;
  if (!incomeItem || !current.some((item) => item.incomeId === incomeItem.id && !item.incomeRemoved)) return current;
  const today = detroitYmd(now);
  return current.map((item) => (item.incomeId === incomeItem.id && !item.incomeRemoved ? { ...item, carriedCents: earnedCents(item, incomeItem, today), periodStart: today, incomeRemoved: true, updatedAt: now } : item));
}

/**
 * The income's date or repeat changed: each set-aside that follows it keeps what it earned through today on the old
 * schedule and counts the new schedule from tomorrow, so what it holds does not move at the edit. An amount-only income
 * edit changes nothing.
 */
export function rebaseForIncomeEdit(list, before, after, now = Date.now()) {
  if (!Array.isArray(list) || !before || !after || (before.recurrence === after.recurrence && before.nextDate === after.nextDate)) return list;
  if (!list.some((item) => item.incomeId === before.id && !item.incomeRemoved)) return list;
  const today = detroitYmd(now);
  const tomorrow = addDays(today, 1);
  return list.map((item) => {
    if (item.incomeId !== before.id || item.incomeRemoved) return item;
    const carried = Number.isSafeInteger(item.carriedCents) ? item.carriedCents : 0;
    const earned = item.periodStart <= today ? item.perPaydayCents * paydaysBetween(before, item.periodStart, today) : 0;
    return { ...item, carriedCents: carried + earned, periodStart: item.periodStart > today ? item.periodStart : tomorrow, updatedAt: now };
  });
}
