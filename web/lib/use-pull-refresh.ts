"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { BLOCKING_SELECTOR, PULL_THRESHOLD, createPull } from "./pull-refresh.mjs";

/**
 * GR: pull down to refresh, and the same refresh for the header's Refresh control. `refresh` is the screen's own quiet load,
 * so errors land in the screen's usual error or offline state. It never starts while a refresh is running or a sheet is open.
 * Only on touch: with a mouse there is no gesture, just the control.
 */
export function usePullRefresh(refresh: () => Promise<unknown> | unknown | false, { enabled = true, blocked }: { enabled?: boolean; blocked?: () => boolean } = {}) {
  const [distance, setDistance] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const runRef = useRef(refresh);
  runRef.current = refresh;
  const blockedRef = useRef(blocked);
  blockedRef.current = blocked;
  const busy = useRef(false);

  const run = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      // The callback returns false when it chose not to run (saving, offline, a card action in flight): no spinner then.
      const started = runRef.current();
      if (started === false) return;
      setRefreshing(true);
      await started;
    } catch {
      // The screen's own load shows its error or offline state.
    } finally {
      busy.current = false;
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return undefined;
    // Backstop for Safari 16+ (the touchmove preventDefault below is the main guard): no native pull-to-reload on screens that have their own.
    const root = document.documentElement;
    const previous = root.style.overscrollBehaviorY;
    root.style.overscrollBehaviorY = "contain";
    const top = () => (document.scrollingElement?.scrollTop ?? window.scrollY) <= 0;
    const pull = createPull({ onRefresh: () => void run(), isBusy: () => busy.current, atTop: top });
    const keepTouch = (target: EventTarget | null) => {
      if (blockedRef.current?.()) return true;
      // An open sheet or panel, a field being edited, or a scroller of its own that is not at its top keeps the touch.
      if (document.querySelector(BLOCKING_SELECTOR)) return true;
      for (let el = target instanceof Element ? target : null; el && el !== document.body; el = el.parentElement) {
        if (el.matches("input, textarea, select, [contenteditable='true']")) return true;
        if (el.scrollTop > 0 && el.scrollHeight > el.clientHeight && /(auto|scroll)/.test(getComputedStyle(el).overflowY)) return true;
      }
      return false;
    };
    const onStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) return pull.cancel();
      pull.start(event.touches[0].clientX, event.touches[0].clientY, { blocked: keepTouch(event.target) });
    };
    const onMove = (event: TouchEvent) => {
      if (event.touches.length !== 1) return;
      const result = pull.move(event.touches[0].clientX, event.touches[0].clientY);
      // Stop Safari's own pull-to-reload for this touch, so exactly one refresh happens.
      if (result.pulling && event.cancelable) event.preventDefault();
      setDistance(result.pulling ? result.distance : 0);
    };
    const onEnd = () => {
      pull.end();
      setDistance(0);
    };
    const onCancel = () => {
      pull.cancel();
      setDistance(0);
    };
    window.addEventListener("touchstart", onStart, { passive: true });
    window.addEventListener("touchmove", onMove, { passive: false });
    window.addEventListener("touchend", onEnd, { passive: true });
    window.addEventListener("touchcancel", onCancel, { passive: true });
    return () => {
      root.style.overscrollBehaviorY = previous;
      window.removeEventListener("touchstart", onStart);
      window.removeEventListener("touchmove", onMove);
      window.removeEventListener("touchend", onEnd);
      window.removeEventListener("touchcancel", onCancel);
    };
  }, [enabled, run]);

  return { distance, refreshing, refresh: run, progress: Math.min(1, distance / PULL_THRESHOLD) };
}

export type PullRefresh = ReturnType<typeof usePullRefresh>;
