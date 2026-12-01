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
