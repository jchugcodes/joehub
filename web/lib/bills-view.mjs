/**
 * Bills' calm layout (FO): what is due soon on top, then the bills in groups by when they are due.
 *
 * The headline is billsDueSummary from overview-rows.mjs, the same figure Overview's Bills row shows: unpaid
 * bills that are overdue or due this week. The groups split it up so the screen visibly reconciles:
 * Overdue + Due this week is the headline, and Later this month and Later follow. Paid bills sit in their own
 * group at the bottom and count in no total, so marking a bill paid moves it there and takes it out of the sums.
 *
 * Input is the bills API's list: each bill already carries its group ("Overdue", "This week", "Later") from
 * billGroup in bills.mjs, worked out in America/Detroit with Monday–Sunday weeks.
 */
import { billsDueSummary } from "./overview-rows.mjs";

export const BILL_SECTIONS = ["Overdue", "Due this week", "Later this month", "Later", "Paid"];

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function cents(bill) {
  return Number.isInteger(bill.amountCents) ? Math.abs(bill.amountCents) : 0;
}

/** Which group a bill is listed under. Unpaid Later bills split at the end of today's month. */
export function billSection(bill, today) {
  if (bill.paid) return "Paid";
  if (bill.group === "Overdue") return "Overdue";
  if (bill.group === "This week") return "Due this week";
  if (typeof today === "string" && typeof bill.dueDate === "string" && bill.dueDate.slice(0, 7) === today.slice(0, 7)) return "Later this month";
  return "Later";
}

/**
 * The whole screen from one bills list:
 * - due: the headline, billsDueSummary's dueCents, with its two parts (overdueCents + weekCents) and counts.
 * - laterMonthCents: unpaid bills due after this week but still this month.
 * - oldestOverdue: the earliest overdue due date, for the one warn line.
 * - sections: the non-empty groups in screen order, each with its total and its bills (due order kept).
 */
export function billsView(bills, today) {
  const list = Array.isArray(bills) ? bills.filter(Boolean) : [];
  const summary = billsDueSummary(list);
  const sections = BILL_SECTIONS.map((name) => {
    const rows = list.filter((bill) => billSection(bill, today) === name);
    return { name, totalCents: rows.reduce((sum, bill) => sum + cents(bill), 0), bills: rows };
  });
  const total = (name) => sections.find((section) => section.name === name).totalCents;
  const overdue = sections.find((section) => section.name === "Overdue").bills;
  return {
    due: {
      dueCents: summary.dueCents,
      overdueCents: total("Overdue"),
      weekCents: total("Due this week"),
      overdue: summary.overdue,
      soon: summary.soon,
    },
    laterMonthCents: total("Later this month"),
    oldestOverdue: overdue.map((bill) => bill.dueDate).filter(Boolean).sort()[0] || null,
    sections: sections.filter((section) => section.bills.length),
  };
}

function day(ymd) {
  if (typeof ymd !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return "";
  const [, month, date] = ymd.split("-").map(Number);
  return `${MONTHS[month - 1]} ${date}`;
}

/** "Nov 9" from a YYYY-MM-DD date, with the year when it is not today's year. */
export function billDay(ymd, today) {
  const label = day(ymd);
  if (!label) return "";
  return typeof today === "string" && ymd.slice(0, 4) !== today.slice(0, 4) ? `${label}, ${ymd.slice(0, 4)}` : label;
}

function cadence(recurrence) {
  if (recurrence === "weekly") return "Weekly";
  if (recurrence === "yearly") return "Yearly";
  return "Monthly";
}

/**
 * A row's one muted line: when it is due (or paid), how often it repeats, the bucket, and the account it is
 * paid from when there is no bucket. Overdue stays muted here as "N days overdue"; one warn line under the headline sums it up.
 */
export function billLine(bill, today, categoryName) {
  const parts = [];
  if (bill.paid) parts.push(bill.paidOn ? `Paid ${billDay(bill.paidOn, today)}` : "Paid", `due ${billDay(bill.dueDate, today)}`);
  else if (bill.group === "Overdue" && bill.overdueDays > 0) parts.push(bill.overdueDays === 1 ? "1 day overdue" : `${bill.overdueDays} days overdue`);
  else parts.push(`Due ${billDay(bill.dueDate, today)}`);
  parts.push(cadence(bill.recurrence));
  // The bucket, or the account when there is no bucket, so the line fits on a phone. The panel shows both.
  if (categoryName && categoryName !== "Uncategorized") parts.push(categoryName);
  else if (bill.accountName) parts.push(bill.accountName);
  return parts.join(" · ");
}

/** The muted line under the headline. Parts that are zero drop out, so it always adds up to what is shown. */
export function billsDueLine(view, money) {
  const { due } = view;
  const parts = [];
  if (due.overdueCents && due.weekCents) parts.push(`${money(due.weekCents)} this week + ${money(due.overdueCents)} overdue`);
  else if (due.overdueCents) parts.push(`${money(due.overdueCents)} overdue`);
  else if (!due.soon) parts.push("Nothing due this week");
  else parts.push(due.soon === 1 ? "1 bill this week" : `${due.soon} bills this week`);
  if (view.laterMonthCents) parts.push(`${money(view.laterMonthCents)} later this month`);
  return parts.join(" · ");
}
