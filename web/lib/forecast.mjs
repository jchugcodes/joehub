/**
 * FG cashflow forecast. Pure: it reads cash balances and bills that are already loaded and writes nothing.
 *
 * Inputs are known figures only:
 * - cash = the Banking group (checking, savings, cash) that is not closed or hidden, as the Cash headline counts it;
 * - bills = the recurring bills on Bills, each charge on its autopay date (nextAutopay in bills-view.mjs).
 * - income = the recurring income Joe entered (FG-2, income.mjs), each payday on its date. It is the only income
 *   forecast.
 * - owed = money still owed on a payment or to a person (SA, an account of type "owed"). With an amount and a due date
 *   inside the window it comes out of cash on that date; with no due date it is listed in `unknowns`, not counted.
 *   A bill or income with no amount, or tied to an account that is not in the cash total, is
 *   listed in `unknowns` and never counted. A stale balance is still the starting point, but it is flagged.
 * Days are America/Detroit calendar days.
 */
import { addDays, detroitYmd } from "./bills.mjs";
import { nextAutopay } from "./bills-view.mjs";

export const FORECAST_DAYS = 30;

function dated(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

export function isCash(account) {
  return Boolean(account) && account.group === "Banking" && !account.closed && !account.hiddenFromNetWorth && !account.groupHidden && Number.isInteger(account.balanceCents);
}

/**
 * Every autopay of one bill from `today` through `end`, each anchored on the stored due date (Jan 31 → Feb 28 → Mar 31).
 * An installment stops at its end date or after its remaining payments (nextAutopay returns null past the date). A
 * paid installment's current period is already counted in endsAfter, so that date is skipped.
 */
export function charges(bill, today, end) {
  const out = [];
  let date = nextAutopay(bill, today);
  if (Number.isInteger(bill.endsAfter) && bill.paid && date === bill.dueDate) date = nextAutopay(bill, addDays(date, 1));
  let guard = 0;
  while (date && date <= end && guard < 400 && !(Number.isInteger(bill.endsAfter) && out.length >= bill.endsAfter)) {
    out.push(date);
    date = nextAutopay(bill, addDays(date, 1));
    guard += 1;
  }
  return out;
}

export function forecastCashflow(accounts, bills, now = Date.now(), days = FORECAST_DAYS, income = []) {
  const today = detroitYmd(now);
  const end = addDays(today, days);
  const cash = (Array.isArray(accounts) ? accounts : []).filter(isCash);
  const base = { today, end, days, unknowns: [], events: [], daily: [], lowest: null, endCents: null, startCents: null, asOf: null, stale: false, staleAccounts: [] };
  if (!cash.length) return { ...base, empty: true };

  const startCents = cash.reduce((sum, account) => sum + account.balanceCents, 0);
  const stamped = cash.map((account) => account.balanceAsOf).filter((value) => typeof value === "string" && value).sort();
  const staleAccounts = cash.filter((account) => account.stale).map((account) => account.name);
  const cashIds = new Set(cash.map((account) => account.id));
  const unknowns = [];
  const raw = [];
  // An Owed item that a live installment pays off is forecast by that bill's schedule, never by its balance too.
  const paidByBills = new Set((Array.isArray(bills) ? bills : []).filter((bill) => bill && bill.owedId && nextAutopay(bill, today)).map((bill) => bill.owedId));

  for (const bill of Array.isArray(bills) ? bills : []) {
    if (!bill || !dated(bill.dueDate)) continue;
    if (!Number.isInteger(bill.amountCents) || bill.amountCents <= 0) {
      unknowns.push({ kind: "amount", billId: bill.id, name: bill.name, detail: "No amount, so it is not counted" });
      continue;
    }
    if (!cashIds.has(bill.accountId)) {
      unknowns.push({ kind: "account", billId: bill.id, name: bill.name, detail: "Paid from an account outside cash, so it is not counted" });
      continue;
    }
    for (const date of charges(bill, today, end)) raw.push({ date, kind: "bill", name: bill.name, billId: bill.id, amountCents: -bill.amountCents });
  }
  for (const item of Array.isArray(income) ? income : []) {
    if (!item || !dated(item.nextDate)) continue;
    if (!Number.isInteger(item.amountCents) || item.amountCents <= 0) {
      unknowns.push({ kind: "amount", incomeId: item.id, name: item.name, detail: "Income with no amount, so it is not counted" });
      continue;
    }
    if (!cashIds.has(item.accountId)) {
      unknowns.push({ kind: "account", incomeId: item.id, name: item.name, detail: "Income lands in an account outside cash, so it is not counted" });
      continue;
    }
    for (const date of charges({ dueDate: item.nextDate, recurrence: item.recurrence }, today, end)) raw.push({ date, kind: "income", name: item.name, incomeId: item.id, amountCents: item.amountCents });
  }
  for (const account of Array.isArray(accounts) ? accounts : []) {
    if (!account || account.type !== "owed" || account.group !== "Owed" || account.closed) continue;
    if (!Number.isInteger(account.balanceCents) || account.balanceCents <= 0) continue;
    if (paidByBills.has(account.id)) {
      unknowns.push({ kind: "installments", owedId: account.id, name: account.name, detail: "Paid by installments" });
      continue;
    }
    if (!dated(account.nextDue)) {
      unknowns.push({ kind: "due", owedId: account.id, name: account.name, detail: "No due date, so it is not counted" });
      continue;
    }
    if (account.nextDue < today) {
      unknowns.push({ kind: "due", owedId: account.id, name: account.name, detail: "Past due, so it is not counted" });
      continue;
    }
    if (account.nextDue <= end) raw.push({ date: account.nextDue, kind: "owed", name: account.name, owedId: account.id, amountCents: -account.balanceCents });
  }
  raw.sort((a, b) => a.date.localeCompare(b.date) || a.amountCents - b.amountCents || String(a.billId ?? a.incomeId ?? a.owedId).localeCompare(String(b.billId ?? b.incomeId ?? b.owedId)));

  let running = startCents;
  let at = 0;
  const events = [];
  const daily = [];
  let lowest = null;
  for (let step = 0; step <= days; step += 1) {
    const date = addDays(today, step);
    while (at < raw.length && raw[at].date === date) {
      running += raw[at].amountCents;
      events.push({ ...raw[at], balanceCents: running });
      at += 1;
    }
    daily.push({ date, balanceCents: running });
    if (!lowest || running < lowest.balanceCents) lowest = { date, balanceCents: running };
  }

  return {
    ...base,
    empty: false,
    startCents,
    endCents: running,
    asOf: stamped[0] || null,
    stale: staleAccounts.length > 0,
    staleAccounts,
    events,
    daily,
    lowest,
    unknowns,
  };
}
