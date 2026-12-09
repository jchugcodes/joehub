"use client";

import { useEffect, useRef } from "react";
import { createPoller, pollInterval } from "./live-poll.mjs";

/**
 * GF: call `run` about every 20 seconds while the tab is visible. Pauses when hidden, never overlaps itself, and stops after
 * 10 minutes with no input (pointer, key, touch or scroll). The next input starts it again with one immediate `onResume`.
 */
export function useLivePoll(run: () => Promise<unknown> | unknown, enabled = true, onResume?: () => Promise<unknown> | unknown) {
  const runRef = useRef(run);
  runRef.current = run;
  const resumeRef = useRef(onResume);
  resumeRef.current = onResume;
  useEffect(() => {
    if (!enabled) return undefined;
    const poller = createPoller({
      run: () => runRef.current(),
      intervalMs: pollInterval(),
      isVisible: () => document.visibilityState !== "hidden",
      onResume: () => resumeRef.current?.(),
    });
    const onVisibility = () => {
      if (document.visibilityState !== "hidden") poller.touch({ resume: false });
      poller.visibility();
    };
    const onFocus = () => poller.touch({ resume: false });
    const onInput = () => poller.touch();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onFocus);
    const inputs = ["pointerdown", "keydown", "touchstart", "scroll"];
    for (const name of inputs) window.addEventListener(name, onInput, { passive: true, capture: true });
    poller.start();
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onFocus);
      for (const name of inputs) window.removeEventListener(name, onInput, { capture: true });
      poller.stop();
    };
  }, [enabled]);
}
