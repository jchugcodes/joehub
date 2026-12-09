/**
 * GF: a light poll for pages that bots write to. One timer at a time, nothing while the tab is hidden,
 * and a new request never starts while the last is still running. Timers and visibility are passed in
 * so the rules can be tested without a browser.
 */

export const LIVE_POLL_MS = 20000;
/** No input for this long and the poll stops, so a tab left open all day costs nothing. */
export const IDLE_STOP_MS = 10 * 60 * 1000;
const MIN_MS = 1000;

/** The interval: window.__joehubPollMs when set (browser tests use a short one), else 20 seconds. */
export function pollInterval(raw = globalThis.__joehubPollMs) {
  const value = Number(raw);
  return Number.isFinite(value) && value >= MIN_MS ? Math.round(value) : LIVE_POLL_MS;
}

export function createPoller({
  run,
  intervalMs = LIVE_POLL_MS,
  isVisible = () => true,
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
  now = () => Date.now(),
  idleMs = IDLE_STOP_MS,
  onResume = () => {},
}) {
  let started = false;
  let timer = null;
  let inflight = false;
  let lastInput = now();
  let idle = false;

  function schedule() {
    if (!started || timer !== null || inflight || !isVisible()) return;
    timer = setTimer(fire, intervalMs);
  }

  async function fire() {
    timer = null;
    if (!started || !isVisible() || inflight) return;
    // Nobody has touched the page for a while: stop until they do (touch() starts it again).
    if (now() - lastInput >= idleMs) {
      idle = true;
      return;
    }
    inflight = true;
    try {
      await run();
    } catch {
      // A failed poll waits for the next one; the page's own load handles its error state.
    } finally {
      inflight = false;
    }
    schedule();
  }

  return {
    start() {
      started = true;
      schedule();
    },
    stop() {
      started = false;
      if (timer !== null) clearTimer(timer);
      timer = null;
    },
    /**
     * Call on a pointer, key, touch or scroll input. It restarts a poll that went idle and, by default, asks the page for one
     * immediate full load (onResume). Focus and visibility changes pass resume: false because the page reloads on those already.
     */
    touch({ resume = true } = {}) {
      lastInput = now();
      if (!idle) return;
      idle = false;
      schedule();
      if (resume) {
        try {
          const result = onResume();
          if (result && typeof result.catch === "function") result.catch(() => {});
        } catch {
          // The next poll tries again.
        }
      }
    },
    /** Call when visibility changes. Hidden stops the timer; visible starts it again (the page's own handler reloads at once). */
    visibility() {
      if (!isVisible()) {
        if (timer !== null) clearTimer(timer);
        timer = null;
      } else {
        schedule();
      }
    },
    state: () => ({ started, waiting: timer !== null, inflight, idle }),
  };
}
