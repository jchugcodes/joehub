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
 * The headline is the monthly cost of every bill (weekly × 52 / 12, yearly / 12), the same figure Overview's
 * Bills row shows (billsRowSummary in overview-rows.mjs reads it from here).
 */
import { addDays, weekStart } from "./bills.mjs";

export const BILL_SECTIONS = ["This week", "Later this month", "Next month", "Later"];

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

/** The next autopay: the stored due date, or the first occurrence after it that is on or after today. */
export function nextAutopay(bill, today) {
  if (!bill || !dated(bill.dueDate)) return null;
  if (!dated(today) || bill.dueDate >= today) return bill.dueDate;
  if (bill.recurrence === "weekly" || bill.recurrence === "biweekly") {
    // Biweekly is for recurring income (FG-2): every 14 days from the stored date. Bills never use it.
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
export function monthlyCents(bills) {
  const list = Array.isArray(bills) ? bills.filter(Boolean) : [];
  let twelfths = 0;
  for (const bill of list) {
    const amount = cents(bill);
    if (bill.recurrence === "weekly") twelfths += amount * 52;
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
    .map((bill) => ({ bill, next: nextAutopay(bill, today) }))
    .sort((left, right) => String(left.next || "9999").localeCompare(String(right.next || "9999")) || String(left.bill.name || "").localeCompare(String(right.bill.name || "")));
  const sections = BILL_SECTIONS.map((name) => {
    const rows = list.filter((row) => billSection(row.next, today) === name);
    return { name, totalCents: rows.reduce((sum, row) => sum + cents(row.bill), 0), rows };
  }).filter((section) => section.rows.length);
  const first = list.find((row) => row.next) || null;
  return {
    monthlyCents: monthlyCents(list.map((row) => row.bill)),
    count: list.length,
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
  if (recurrence === "yearly") return "Yearly";
  return "Monthly";
}

/** A row's one muted line: when it next autopays, how often, and the bucket (or the account when it has none). */
export function billLine(bill, next, today, categoryName) {
  const parts = [`Autopays ${billDay(next, today)}`, cadence(bill.recurrence)];
  if (categoryName && categoryName !== "Uncategorized") parts.push(categoryName);
  else if (bill.accountName) parts.push(bill.accountName);
  return parts.join(" · ");
}

/** The muted line under the headline, and the note on Overview's Bills row. */
export function nextLine(view, today) {
  if (!view || !view.next) return "No recurring bills";
  return `Next: ${view.next.bill.name}, ${billDay(view.next.date, today)}`;
}
