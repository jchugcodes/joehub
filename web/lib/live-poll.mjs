/**
 * GF: a light poll for pages that bots write to. One timer at a time, nothing while the tab is hidden,
 * and a new request never starts while the last is still running. Timers and visibility are passed in
 * so the rules can be tested without a browser.
 */

export const LIVE_POLL_MS = 20000;
const MIN_MS = 1000;

/** The interval: NEXT_PUBLIC_LIVE_POLL_MS when set (tests use a short one), else 20 seconds. */
export function pollInterval(raw = process.env.NEXT_PUBLIC_LIVE_POLL_MS) {
  const value = Number(raw);
  return Number.isFinite(value) && value >= MIN_MS ? Math.round(value) : LIVE_POLL_MS;
}

export function createPoller({
  run,
  intervalMs = LIVE_POLL_MS,
  isVisible = () => true,
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
}) {
  let started = false;
  let timer = null;
  let inflight = false;

  function schedule() {
    if (!started || timer !== null || inflight || !isVisible()) return;
    timer = setTimer(fire, intervalMs);
  }

  async function fire() {
    timer = null;
    if (!started || !isVisible() || inflight) return;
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
    /** Call when visibility changes. Hidden stops the timer; visible starts it again (the page's own handler reloads at once). */
    visibility() {
      if (!isVisible()) {
        if (timer !== null) clearTimer(timer);
        timer = null;
      } else {
        schedule();
      }
    },
    state: () => ({ started, waiting: timer !== null, inflight }),
  };
}
