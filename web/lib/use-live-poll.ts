"use client";

import { useEffect, useRef } from "react";
import { createPoller, pollInterval } from "./live-poll.mjs";

/** GF: call `run` about every 20 seconds while the tab is visible. Pauses when hidden; never overlaps itself. */
export function useLivePoll(run: () => Promise<unknown> | unknown, enabled = true) {
  const runRef = useRef(run);
  runRef.current = run;
  useEffect(() => {
    if (!enabled) return undefined;
    const poller = createPoller({
      run: () => runRef.current(),
      intervalMs: pollInterval(),
      isVisible: () => document.visibilityState !== "hidden",
    });
    const onVisibility = () => poller.visibility();
    document.addEventListener("visibilitychange", onVisibility);
    poller.start();
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      poller.stop();
    };
  }, [enabled]);
}
