/**
 * Small, pure summaries for the Finance Overview rows.
 * Each one reads data the app already loads and returns the figures a row shows,
 * so the totals on Overview match the screens they link to.
 */

/**
 * This week against its caps, the way Spending's week headline sums it: only buckets with a cap count,
 * so "spent of caps" compares like with like. Uncapped and uncategorized spending is on Spending's week view.
 */
export function weekCapsSummary(caps) {
  const rows = Array.isArray(caps) ? caps : [];
  let spentCents = 0;
  let capCents = 0;
  let totalCents = 0;
  const over = [];
  for (const cap of rows) {
    if (!cap) continue;
    const capped = Number.isInteger(cap.capCents) && cap.capCents > 0;
    totalCents += Number.isInteger(cap.spentCents) ? cap.spentCents : 0;
    if (capped) {
      spentCents += Number.isInteger(cap.spentCents) ? cap.spentCents : 0;
      capCents += cap.capCents;
    }
    if (cap.state === "over") over.push({ name: cap.name, status: cap.status });
  }
  // With no caps set, the row falls back to everything spent in its buckets this week.
  return { spentCents, capCents, totalCents, over };
}

/** The words under the week row: what is over, or how long is left. */
export function weekCapsNote(summary, daysLeft) {
  const over = summary && Array.isArray(summary.over) ? summary.over : [];
  if (over.length === 1) return `${over[0].name} ${over[0].status}`;
  if (over.length > 1) return `${over[0].name} and ${over.length - 1} more over`;
  if (daysLeft == null) return "";
  return daysLeft === 1 ? "1 day left" : `${daysLeft} days left`;
}

/** Income minus spending for the current month row of the income-vs-spent flow. */
export function monthCashFlow(flow) {
  const months = flow && Array.isArray(flow.Month) ? flow.Month : [];
  const row = months.find((item) => item && item.current) || null;
  if (!row) return null;
  const incomeCents = Number.isInteger(row.incomeCents) ? row.incomeCents : 0;
  const spentCents = Number.isInteger(row.spentCents) ? row.spentCents : 0;
  return { incomeCents, spentCents, netCents: incomeCents - spentCents };
}

/** Unpaid bills that are overdue or due this week, as the Bills page groups them. */
export function billsDueSummary(bills) {
  const rows = Array.isArray(bills) ? bills : [];
  let dueCents = 0;
  let overdue = 0;
  let soon = 0;
  for (const bill of rows) {
    if (!bill || bill.paid) continue;
    if (bill.group !== "Overdue" && bill.group !== "This week") continue;
    dueCents += Number.isInteger(bill.amountCents) ? Math.abs(bill.amountCents) : 0;
    if (bill.group === "Overdue") overdue += 1;
    else soon += 1;
  }
  return { dueCents, overdue, soon };
}

/** The pieces of the line under the bills row; only the overdue piece is an alert. */
export function billsDueParts(summary) {
  if (!summary || (!summary.overdue && !summary.soon)) return [{ text: "Nothing due this week", alert: false }];
  const parts = [];
  if (summary.overdue) parts.push({ text: `${summary.overdue} overdue`, alert: true });
  if (summary.soon) parts.push({ text: `${summary.soon} due this week`, alert: false });
  return parts;
}

/** The words under the bills row. */
export function billsDueNote(summary) {
  return billsDueParts(summary)
    .map((part) => part.text)
    .join(" · ");
}

export const BILLS_REFRESH_MS = 60_000;

/**
 * Whether Overview should read Bills again on a refresh: never tried yet, a minute or more since the last attempt
 * (a failed read counts, so errors retry once a minute, not on every poll), or the day has turned since the last
 * good read (so overdue and due-this-week move on when the app is reopened the next morning).
 */
export function billsStale(last, now, today) {
  if (!last || !Number.isFinite(last.at)) return true;
  if (today && last.day && today !== last.day) return true;
  return now - last.at >= BILLS_REFRESH_MS;
}

/** Whether any of these amounts has cents, so a row can show all of them the same way and still add up. */
export function anyCents(...amounts) {
  return amounts.some((cents) => Number.isFinite(cents) && Math.round(Math.abs(cents)) % 100 !== 0);
}
