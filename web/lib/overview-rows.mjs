/**
 * Small, pure summaries for the Finance Overview rows.
 * Each one reads data the app already loads and returns the figures a row shows,
 * so the totals on Overview match the screens they link to.
 */

/** This week's caps, summed the way Spending's week view sums them. */
export function weekCapsSummary(caps) {
  const rows = Array.isArray(caps) ? caps : [];
  let spentCents = 0;
  let capCents = 0;
  const over = [];
  for (const cap of rows) {
    if (!cap) continue;
    spentCents += Number.isInteger(cap.spentCents) ? cap.spentCents : 0;
    if (Number.isInteger(cap.capCents)) capCents += cap.capCents;
    if (cap.state === "over") over.push({ name: cap.name, status: cap.status });
  }
  return { spentCents, capCents, over };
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

/** The words under the bills row. */
export function billsDueNote(summary) {
  if (!summary || (!summary.overdue && !summary.soon)) return "Nothing due this week";
  const parts = [];
  if (summary.overdue) parts.push(`${summary.overdue} overdue`);
  if (summary.soon) parts.push(`${summary.soon} due this week`);
  return parts.join(" · ");
}
