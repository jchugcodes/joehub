/**
 * Shared motion tokens. app/globals.css mirrors them as --motion-* and --ease-* (tests/brand.test.mjs
 * keeps the two equal). The launch screen uses them now; XL (loading and depth) builds on them.
 *
 * quick: small state changes and every transition under reduced motion.
 * base:  fades and hand-offs, such as the launch screen leaving.
 * slow:  things that travel, such as sheets and panels (the phone sheet opens at 320).
 * standard ease: the curve sheets and panels already use (lib/overlay-motion.mjs).
 * fade ease: a soft start and a quiet landing for opacity.
 */
export const MOTION = {
  quickMs: 120,
  baseMs: 240,
  slowMs: 320,
  easeStandard: "cubic-bezier(0.32, 0.72, 0, 1)",
  easeFade: "cubic-bezier(0.2, 0, 0, 1)",
};

export function prefersReducedMotion(win = typeof window === "undefined" ? undefined : window) {
  try {
    return Boolean(win && win.matchMedia("(prefers-reduced-motion: reduce)").matches);
  } catch {
    return false;
  }
}

/** Parse "cubic-bezier(x1, y1, x2, y2)" into an easing function of progress 0..1, so script-driven motion uses the same curves as CSS. */
export function easingFor(curve) {
  const match = /cubic-bezier\(\s*([\d.-]+)\s*,\s*([\d.-]+)\s*,\s*([\d.-]+)\s*,\s*([\d.-]+)\s*\)/.exec(curve);
  if (!match) return (t) => t;
  const [x1, y1, x2, y2] = match.slice(1).map(Number);
  const axis = (a, b, t) => 3 * a * (1 - t) ** 2 * t + 3 * b * (1 - t) * t ** 2 + t ** 3;
  return (x) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 24; i += 1) {
      const mid = (lo + hi) / 2;
      if (axis(x1, x2, mid) < x) lo = mid;
      else hi = mid;
    }
    return axis(y1, y2, (lo + hi) / 2);
  };
}
