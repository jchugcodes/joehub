/**
 * GR: pull down to refresh. The gesture rules live here so they can be tested without a browser.
 * A pull counts only when the touch started with the page scrolled to the top, goes down more than sideways,
 * and is let go past the threshold. One pull gives at most one refresh, and none while a load is already running.
 */

/** Pull distance (after the 0.5 resistance) that triggers a refresh: about 96px of finger travel. */
export const PULL_THRESHOLD = 48;
/** Anything open that should keep the touch: a sheet, panel or dialog, or a confirm. */
export const BLOCKING_SELECTOR = '[role="dialog"], [role="alertdialog"]';
export const PULL_MAX = 96;
const SLOP = 8;
const RESISTANCE = 0.5;

export function createPull({ onRefresh, isBusy = () => false, atTop = () => true, threshold = PULL_THRESHOLD, max = PULL_MAX }) {
  let phase = "idle"; // idle | undecided | pulling | ignored
  let x0 = 0;
  let y0 = 0;
  let distance = 0;

  const reset = () => {
    phase = "idle";
    distance = 0;
  };

  return {
    /** Begin a touch. Pass blocked: true when something (an open sheet, a field) should keep the touch to itself. */
    start(x, y, { blocked = false } = {}) {
      reset();
      if (blocked || !atTop()) {
        phase = "ignored";
        return;
      }
      phase = "undecided";
      x0 = x;
      y0 = y;
    },
    /** A move. `pulling` says the page should not scroll (or reload natively) for this touch. */
    move(x, y) {
      if (phase === "ignored" || phase === "idle") return { pulling: false, distance: 0 };
      const dx = x - x0;
      const dy = y - y0;
      if (phase === "undecided") {
        if (Math.abs(dx) < SLOP && Math.abs(dy) < SLOP) return { pulling: false, distance: 0 };
        // Sideways, upward, or the page started to scroll: this touch is not ours (swipes, normal scrolling).
        if (dy <= 0 || Math.abs(dx) >= dy) {
          phase = "ignored";
          return { pulling: false, distance: 0 };
        }
        phase = "pulling";
      }
      if (!atTop()) {
        reset();
        phase = "ignored";
        return { pulling: false, distance: 0 };
      }
      distance = Math.min(max, Math.max(0, dy * RESISTANCE));
      return { pulling: true, distance };
    },
    /** The touch ended. Returns true when it started a refresh. */
    end() {
      const fire = phase === "pulling" && distance >= threshold && !isBusy();
      reset();
      if (fire) {
        onRefresh();
        return true;
      }
      return false;
    },
    cancel: reset,
    state: () => ({ phase, distance }),
  };
}
