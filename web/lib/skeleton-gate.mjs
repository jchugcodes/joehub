/**
 * When a screen shows its skeleton (XL). A load that answers within SKELETON_DELAY_MS never shows one,
 * so a fast load has no flash: the content simply arrives. Once a skeleton is on screen it stays for at
 * least SKELETON_MIN_MS, counted from when it appeared, so it never blinks. A slow load that has already
 * shown the skeleton that long hands over to the content at once. Either way the content then arrives
 * in one reveal (the .reveal class in app/globals.css).
 */
export const SKELETON_DELAY_MS = 180;
export const SKELETON_MIN_MS = 400;

const HOLDS = new Set(["skel", "refresh", "section", "error", "empty"]);

export function readSkeletonHold(search, enabled) {
  if (!enabled) return "";
  const params = typeof search === "string" ? new URLSearchParams(search.replace(/^\?/, "")) : search;
  const value = params?.get?.("xd") || "";
  return HOLDS.has(value) ? value : "";
}

function browserClock() {
  return {
    now() {
      return Date.now();
    },
    later(fn, ms) {
      return setTimeout(fn, ms);
    },
    clear(id) {
      clearTimeout(id);
    },
  };
}

export function createSkeletonGate(clock = browserClock()) {
  let phase = "idle";
  let timer = null;
  let shownAt = 0;
  const listeners = new Set();

  function snapshot() {
    return { phase, skeleton: phase === "skeleton" };
  }

  function emit() {
    const snap = snapshot();
    for (const listener of listeners) listener(snap);
  }

  function clear() {
    if (timer != null) {
      clock.clear(timer);
      timer = null;
    }
  }

  function later(fn, ms) {
    clear();
    timer = clock.later(() => {
      timer = null;
      fn();
    }, ms);
  }

  // Leave the skeleton no sooner than SKELETON_MIN_MS after it appeared; leave anything else now.
  function settle(next) {
    const wait = phase === "skeleton" ? SKELETON_MIN_MS - (clock.now() - shownAt) : 0;
    if (wait > 0) {
      later(() => {
        phase = next;
        emit();
      }, wait);
      return;
    }
    clear();
    phase = next;
    emit();
  }

  return {
    phase: () => phase,
    skeleton: () => phase === "skeleton",
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    start({ cached = false } = {}) {
      clear();
      if (cached) {
        phase = "ready";
        emit();
        return;
      }
      phase = "pending";
      emit();
      later(() => {
        if (phase !== "pending") return;
        phase = "skeleton";
        shownAt = clock.now();
        emit();
      }, SKELETON_DELAY_MS);
    },
    resolve() {
      if (phase === "ready" || phase === "error") return;
      settle("ready");
    },
    fail() {
      if (phase === "error") return;
      settle("error");
    },
    force(next) {
      clear();
      phase = next;
      if (next === "skeleton") shownAt = clock.now();
      emit();
    },
    stop() {
      clear();
    },
  };
}
