/**
 * TJ + GH: swipe a row left to delete it. The gesture rules live here so they can be tested without a browser.
 * A swipe starts only when the finger goes more sideways than down and to the left. Going vertical first hands the touch
 * to scrolling (and Safari's own pull to reload) for good. Going right does nothing. Let go past the threshold to delete;
 * a shorter swipe snaps back.
 */

export const SWIPE_SLOP = 8;
export const SWIPE_MIN = 72;
export const SWIPE_MAX_THRESHOLD = 120;

/** How far a row of this width must travel to count: about a third of it, between 72 and 120px. */
export function swipeThreshold(width) {
  return Math.min(SWIPE_MAX_THRESHOLD, Math.max(SWIPE_MIN, Math.round((width || 0) * 0.33)));
}

export function createSwipe() {
  let phase = "idle"; // idle | undecided | swiping | ignored
  let x0 = 0;
  let y0 = 0;
  let width = 0;
  let offset = 0;

  const reset = () => {
    phase = "idle";
    offset = 0;
  };

  return {
    /** Begin a touch. Pass blocked: true to keep the touch out of the swipe (a disabled row). */
    start(x, y, { width: rowWidth = 0, blocked = false } = {}) {
      reset();
      if (blocked) {
        phase = "ignored";
        return;
      }
      phase = "undecided";
      x0 = x;
      y0 = y;
      width = rowWidth;
    },
    /** A move. `swiping` says the row follows the finger and the page must not scroll for this touch. */
    move(x, y) {
      if (phase === "idle" || phase === "ignored") return { swiping: false, offset: 0 };
      const dx = x - x0;
      const dy = y - y0;
      if (phase === "undecided") {
        if (Math.abs(dx) < SWIPE_SLOP && Math.abs(dy) < SWIPE_SLOP) return { swiping: false, offset: 0 };
        // Down, up, or to the right: scrolling, pull to refresh, or nothing. Never a swipe.
        if (dx >= 0 || Math.abs(dx) <= Math.abs(dy)) {
          phase = "ignored";
          return { swiping: false, offset: 0 };
        }
        phase = "swiping";
      }
      // Never further than the row is wide, and never to the right of where it rests.
      offset = Math.max(-(width || Infinity), Math.min(0, dx));
      return { swiping: true, offset };
    },
    /** The touch ended. `commit` is true when it went far enough to delete. */
    end() {
      const result = { swiped: phase === "swiping", commit: phase === "swiping" && -offset >= swipeThreshold(width) };
      reset();
      return result;
    },
    cancel: reset,
    state: () => ({ phase, offset }),
  };
}
