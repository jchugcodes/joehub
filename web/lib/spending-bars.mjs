/**
 * Bar for one spending row. A cap or estimate fills against that amount. Otherwise the bar is that row's share of the period, and it is never marked over.
 * Since FO (Dec 2), fills are quiet: muted ink against a cap, the lighter inactive tone for a share, and warn only when over.
 * Bucket colors stay a data palette for the marks; they no longer color the bars.
 */

// --chart-negative is the warn role (true red). The over fill is a darker step of it, so a full bar reads as one block of attention, stays distinct from the warn text beside it, and never matches a category color.
export const OVER_FILL = "color-mix(in srgb, var(--chart-negative) 80%, black)";

export function categoryBar(item, periodSpent) {
  const cap = item && item.capCents;
  const percent = item && item.percent;
  const hasCap = Number.isInteger(cap) && cap > 0 && typeof percent === "number";
  if (hasCap) {
    const over = percent > 100;
    return {
      mode: "estimate",
      width: Math.min(100, Math.max(0, percent)),
      over,
      color: over ? OVER_FILL : "var(--muted)",
    };
  }
  const spent = Number.isInteger(periodSpent) && periodSpent > 0 ? periodSpent : 0;
  const rowSpent = item && Number.isInteger(item.spentCents) ? item.spentCents : 0;
  const share = spent > 0 ? Math.min(100, Math.max(rowSpent > 0 ? 1 : 0, Math.round((rowSpent / spent) * 100))) : 0;
  return {
    mode: "share",
    width: share,
    over: false,
    color: "var(--inactive)",
  };
}
