/**
 * Bills' calm layout (FO, reworked Dec 2 from Joe): a list of the recurring bills that autopay, and when.
 * There is no manual paid tracking on screen.
 *
 * The next autopay date is worked out here, on the screen, from the stored due date and the recurrence: the
 * first occurrence on or after today (America/Detroit). Reading bills only rolls a stored date forward for a
 * bill that was marked paid (rollBill in bills.mjs); an unpaid bill keeps its old date. So a past date simply
 * steps forward a week, a month or a year at a time and a bill never shows as overdue. Monthly and yearly steps
 * count from the stored date, so a bill due on the 31st autopays on the last day of shorter months and returns
 * to the 31st after. The paid flag is ignored: autopay settles it.
 *
 * A bill can end (installments): after endsAfter more payments, or on endsOn. An ended bill stops: it has no next
 * autopay, it is not in the monthly cost or the forecast, and it stays listed under Done.
 *
 * The headline is the monthly cost of every live bill (weekly × 52 / 12, every 2 weeks × 26 / 12, yearly / 12), the same figure Overview's
 * Bills row shows (billsRowSummary in overview-rows.mjs reads it from here).
 */
import { addDays, weekStart } from "./bills.mjs";

export const BILL_SECTIONS = ["This week", "Later this month", "Next month", "Later", "Done"];

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function dated(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function cents(bill) {
  return Number.isInteger(bill.amountCents) ? Math.abs(bill.amountCents) : 0;
}

/** The anchor date moved by whole months, clamped to the end of a shorter month (Jan 31 + 1 → Feb 28). */
function plusMonths(ymd, count) {
  const [year, month, day] = ymd.split("-").map(Number);
  const first = new Date(Date.UTC(year, month - 1 + count, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(day, last))).toISOString().slice(0, 10);
}

function dayNumber(ymd) {
  const [year, month, day] = ymd.split("-").map(Number);
  return Math.round(Date.UTC(year, month - 1, day) / 86_400_000);
}

/** An installment has ended: no payments left, or the next one falls after its end date. */
export function billDone(bill, today) {
  if (!bill) return false;
  if (bill.endsAfter === 0) return true;
  return dated(bill.endsOn) && dated(bill.dueDate) && stepForward(bill, today) > bill.endsOn;
}

/** The next autopay: the stored due date, or the first occurrence after it that is on or after today. Null once ended. */
export function nextAutopay(bill, today) {
  if (!bill || !dated(bill.dueDate)) return null;
  if (bill.endsAfter === 0) return null;
  const next = stepForward(bill, today);
  return dated(bill.endsOn) && next > bill.endsOn ? null : next;
}

function stepForward(bill, today) {
  if (!dated(today) || bill.dueDate >= today) return bill.dueDate;
  if (bill.recurrence === "weekly" || bill.recurrence === "biweekly") {
    // Every 7 days, or every 14 (installments and recurring income), from the stored date.
    const span = bill.recurrence === "biweekly" ? 14 : 7;
    const steps = Math.ceil((dayNumber(today) - dayNumber(bill.dueDate)) / span);
    return addDays(bill.dueDate, steps * span);
  }
  const step = bill.recurrence === "yearly" ? 12 : 1;
  const [dy, dm] = bill.dueDate.split("-").map(Number);
  const [ty, tm] = today.split("-").map(Number);
  let count = Math.floor(((ty - dy) * 12 + (tm - dm)) / step) * step;
  let next = plusMonths(bill.dueDate, count);
  while (next < today) {
    count += step;
    next = plusMonths(bill.dueDate, count);
  }
  return next;
}

/** What all the bills cost in an average month: monthly as is, weekly × 52 / 12, yearly / 12, rounded once. */
export function monthlyCents(bills, today) {
  const list = (Array.isArray(bills) ? bills.filter(Boolean) : []).filter((bill) => !billDone(bill, today));
  let twelfths = 0;
  for (const bill of list) {
    const amount = cents(bill);
    if (bill.recurrence === "weekly") twelfths += amount * 52;
    else if (bill.recurrence === "biweekly") twelfths += amount * 26;
    else if (bill.recurrence === "yearly") twelfths += amount;
    else twelfths += amount * 12;
  }
  return Math.round(twelfths / 12);
}

function monthAfter(ymd) {
  return plusMonths(`${ymd.slice(0, 7)}-01`, 1).slice(0, 7);
}

/** Which group a bill is listed under, by its next autopay. Days of this week in next month are this week. */
export function billSection(next, today) {
  if (next == null) return "Done";
  if (!dated(next) || !dated(today)) return "Later";
  if (next <= addDays(weekStart(today), 6)) return "This week";
  if (next.slice(0, 7) === today.slice(0, 7)) return "Later this month";
  if (next.slice(0, 7) === monthAfter(today)) return "Next month";
  return "Later";
}

/**
 * The whole screen from one bills list:
 * - monthlyCents: the headline.
 * - next: the bill that autopays first ({ bill, date }), or null.
 * - sections: the non-empty groups in screen order, each with the sum of its next charges and its rows
 *   ({ bill, next }) in autopay order.
 */
export function billsView(bills, today) {
  const list = (Array.isArray(bills) ? bills.filter(Boolean) : [])
    .map((bill) => ({ bill, next: nextAutopay(bill, today), done: billDone(bill, today) }))
    .sort((left, right) => String(left.next || "9999").localeCompare(String(right.next || "9999")) || String(left.bill.name || "").localeCompare(String(right.bill.name || "")));
  const sections = BILL_SECTIONS.map((name) => {
    const rows = list.filter((row) => (name === "Done" ? row.done : !row.done && billSection(row.next, today) === name));
    return { name, totalCents: name === "Done" ? 0 : rows.reduce((sum, row) => sum + cents(row.bill), 0), rows };
  }).filter((section) => section.rows.length);
  const first = list.find((row) => row.next && !row.done) || null;
  return {
    monthlyCents: monthlyCents(list.map((row) => row.bill), today),
    count: list.filter((row) => !row.done).length,
    next: first ? { bill: first.bill, date: first.next } : null,
    sections,
  };
}

/** "Nov 9" from a YYYY-MM-DD date, with the year when it is not today's year. */
export function billDay(ymd, today) {
  if (!dated(ymd)) return "";
  const [, month, date] = ymd.split("-").map(Number);
  const label = `${MONTHS[month - 1]} ${date}`;
  return dated(today) && ymd.slice(0, 4) !== today.slice(0, 4) ? `${label}, ${ymd.slice(0, 4)}` : label;
}

export function cadence(recurrence) {
  if (recurrence === "weekly") return "Weekly";
  if (recurrence === "biweekly") return "Every 2 weeks";
  if (recurrence === "yearly") return "Yearly";
  return "Monthly";
}

/** How an installment ends, for its row: "3 left", "Ends Mar 1", or "Done". Empty for a bill that never ends. */
export function endLabel(bill, today) {
  if (!bill) return "";
  if (billDone(bill, today)) return "Done";
  if (Number.isInteger(bill.endsAfter)) return `${bill.endsAfter} left`;
  if (dated(bill.endsOn)) return `Ends ${billDay(bill.endsOn, today)}`;
  return "";
}

/** A row's one muted line: when it next autopays, how often, how it ends, and the bucket (or the account when it has none). */
export function billLine(bill, next, today, categoryName) {
  const done = billDone(bill, today);
  const ends = endLabel(bill, today);
  const parts = [done ? "Done" : `Autopays ${billDay(next, today)}`, cadence(bill.recurrence)];
  if (ends && !done) parts.push(ends);
  if (categoryName && categoryName !== "Uncategorized") parts.push(categoryName);
  else if (bill.accountName) parts.push(bill.accountName);
  return parts.join(" · ");
}

/** The muted line under the headline, and the note on Overview's Bills row. */
export function nextLine(view, today) {
  if (!view || !view.next) return "No recurring bills";
  return `Next: ${view.next.bill.name}, ${billDay(view.next.date, today)}`;
}

/**
 * BC: a bill's renewal or cancellation intention, for its row and panel. Tracking only. "Cancel by Jan 5", or
 * "Renew" with no date; once the date has passed and the bill is still live it reads "Cancel overdue" (overdue: true).
 * Null when the bill has no plan.
 */
export function planLabel(bill, today) {
  if (!bill || (bill.plan !== "renew" && bill.plan !== "cancel")) return null;
  const verb = bill.plan === "cancel" ? "Cancel" : "Renew";
  const by = dated(bill.planBy) ? bill.planBy : null;
  if (by && dated(today) && by < today && !billDone(bill, today)) return { text: `${verb} overdue`, overdue: true };
  return { text: by ? `${verb} by ${billDay(by, today)}` : verb, overdue: false };
}
