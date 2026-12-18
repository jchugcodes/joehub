/**
 * The math behind the design-system gauges (components/Ticks.tsx, StackBar.tsx, ProgressBar.tsx,
 * FillTile.tsx), kept here so it is tested without a browser. docs/DESIGN_SYSTEM.md has the rules.
 */

/** A part's value as a usable non-negative number. */
function amount(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** A percentage clamped to 0..100. Anything that is not a number reads as 0. */
export function clampPct(pct) {
  const n = Number(pct);
  if (!Number.isFinite(n)) return 0;
  return Math.min(100, Math.max(0, n));
}

/**
 * How many of `count` ticks each part gets. The counts always add up to `count`, each part with a
 * value gets at least one tick (so a small amount never disappears), and the rest go by largest
 * remainder. With nothing to show, every tick goes to the last part (the empty track).
 * @param {{ value: number }[]} parts
 * @param {number} count
 * @returns {number[]}
 */
export function tickCounts(parts, count) {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  const values = parts.map((part) => amount(part.value));
  const total = values.reduce((sum, value) => sum + value, 0);
  const counts = values.map(() => 0);
  if (n === 0 || parts.length === 0) return counts;
  if (total === 0) {
    counts[counts.length - 1] = n;
    return counts;
  }
  const exact = values.map((value) => (value / total) * n);
  exact.forEach((share, at) => (counts[at] = Math.floor(share)));
  let left = n - counts.reduce((sum, c) => sum + c, 0);
  const order = exact.map((share, at) => ({ at, rest: share - Math.floor(share) })).sort((a, b) => b.rest - a.rest || a.at - b.at);
  for (const { at } of order) {
    if (left <= 0) break;
    counts[at] += 1;
    left -= 1;
  }
  // A part with a value keeps at least one tick, taken from the part with the most.
  values.forEach((value, at) => {
    if (value <= 0 || counts[at] > 0) return;
    const donor = counts.reduce((best, c, i) => (c > counts[best] ? i : best), 0);
    if (counts[donor] > 1) {
      counts[donor] -= 1;
      counts[at] = 1;
    }
  });
  return counts;
}

/**
 * The color of each tick, in order.
 * @param {{ value: number, color: string }[]} parts
 * @param {number} count
 * @returns {string[]}
 */
export function tickCells(parts, count) {
  const counts = tickCounts(parts, count);
  return parts.flatMap((part, at) => Array.from({ length: counts[at] }, () => part.color));
}

/**
 * The parts of a StackBar that draw, each with its share of the whole (the shares add up to 1).
 * Order is kept, so parts grow and shrink in place.
 * @template {{ value: number }} P
 * @param {P[]} parts
 * @returns {(P & { share: number })[]}
 */
export function stackShares(parts) {
  const drawn = parts.filter((part) => amount(part.value) > 0);
  const total = drawn.reduce((sum, part) => sum + amount(part.value), 0);
  return drawn.map((part) => ({ ...part, share: amount(part.value) / total }));
}

/**
 * What a FillTile draws. Over a cap, the whole tile turns warn, the fill is full, and the icon
 * becomes the alert, so the state never rests on color alone.
 * @param {{ pct: number, color: string, icon: string, over?: boolean }} tile
 */
export function fillTileState({ pct, color, icon, over = false }) {
  if (over) return { over: true, color: "var(--warn)", icon: "alert", pct: 100 };
  return { over: false, color, icon, pct: clampPct(pct) };
}

/** Whole dollars with a typographic minus, as the hero and tiles show them. Cents are left out. */
export function moneyParts(value) {
  const n = Math.round(Number(value) || 0);
  return { sign: n < 0 ? "−" : "", digits: Math.abs(n).toLocaleString("en-US") };
}
