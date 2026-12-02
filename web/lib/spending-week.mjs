/**
 * How Spending's week view splits a week (FO, Dec 2).
 *
 * The headline compares like with like: spending in buckets that have a cap, against the caps total.
 * Everything else spent that week (buckets without a cap, and uncategorized) is "outside caps".
 * Capped plus outside is the week's total, which is every expense and refund on Transactions for the
 * same week, less hidden buckets (they stay out of every total, as on the month view).
 */

import { money } from "./finance.mjs";

export function isCapped(item) {
  return Boolean(item) && Number.isInteger(item.capCents) && item.capCents > 0;
}

function bySpend(left, right) {
  return right.spentCents - left.spentCents || (left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
}

function cents(value) {
  return Number.isInteger(value) ? value : 0;
}

/** Capped rows (every capped bucket, even at $0, since the cap still matters) and the rows outside caps that carry spending. */
export function weekSplit(snapshot) {
  const categories = Array.isArray(snapshot?.categories) ? snapshot.categories : [];
  const capped = categories.filter(isCapped).sort(bySpend);
  const outside = categories.filter((item) => !isCapped(item) && cents(item.spentCents) !== 0).sort(bySpend);
  const cappedSpentCents = Number.isInteger(snapshot?.cappedSpentCents) ? snapshot.cappedSpentCents : capped.reduce((sum, item) => sum + cents(item.spentCents), 0);
  const capsCents = capped.reduce((sum, item) => sum + item.capCents, 0);
  const totalCents = Number.isInteger(snapshot?.spentCents) ? snapshot.spentCents : cappedSpentCents + outside.reduce((sum, item) => sum + cents(item.spentCents), 0);
  return {
    capped,
    outside,
    cappedSpentCents,
    capsCents,
    totalCents,
    outsideCents: totalCents - cappedSpentCents,
    over: capsCents > 0 && cappedSpentCents > capsCents,
  };
}

/** The muted line under the week headline. It shows the sum: capped plus outside is the total. */
export function weekTotalLine(split) {
  if (!split || !split.capsCents) return "";
  if (!split.outsideCents) return "Nothing spent outside caps";
  return `${money(split.totalCents)} spent in all · ${money(split.outsideCents)} outside caps`;
}

