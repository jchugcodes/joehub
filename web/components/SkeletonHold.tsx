"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { createSkeletonGate, readSkeletonHold } from "../lib/skeleton-gate.mjs";
import { LoadError } from "./Skeleton";

/**
 * The skeleton phase for a screen (lib/skeleton-gate.mjs). `pending` is true while the first load runs;
 * `failed` is true when it ended without data. A failure ends the skeleton the same way data does (after
 * its minimum), so the error replaces the skeleton instead of showing under it. `restart` starts the
 * gate again for a retry, so a slow retry shows the skeleton and a fast one does not.
 */
export function useSkeletonPhase(enabled: boolean, hold: string, pending: boolean, cached: boolean, failed = false) {
  const [phase, setPhase] = useState(enabled ? "idle" : "ready");
  const [refreshing, setRefreshing] = useState(false);
  const gateRef = useRef<ReturnType<typeof createSkeletonGate> | null>(null);
  const pendingRef = useRef(pending);
  const cachedRef = useRef(cached);
  pendingRef.current = pending;
  cachedRef.current = cached;

  useEffect(() => {
    if (!enabled) {
      setPhase("ready");
      setRefreshing(false);
      return;
    }
    const gate = createSkeletonGate();
    gateRef.current = gate;
    const unsub = gate.subscribe((snap: { phase: string }) => setPhase(snap.phase));
    if (hold === "skel") gate.force("skeleton");
    else if (hold === "error") gate.force("error");
    else if (hold === "empty" || hold === "refresh" || cachedRef.current || !pendingRef.current) gate.start({ cached: true });
    else gate.start();
    return () => {
      unsub();
      gate.stop();
      if (gateRef.current === gate) gateRef.current = null;
    };
  }, [enabled, hold]);

  useEffect(() => {
    if (!enabled) return;
    if (hold === "refresh") {
      setRefreshing(true);
      return;
    }
    setRefreshing(Boolean(cached && pending && hold !== "skel" && hold !== "error" && hold !== "empty"));
    if (!hold && !pending) {
      if (failed) gateRef.current?.fail();
      else gateRef.current?.resolve();
    }
  }, [enabled, hold, pending, cached, failed]);

  const restart = useCallback(() => {
    gateRef.current?.start();
  }, []);

  return { phase: enabled ? phase : "ready", refreshing: enabled && (hold === "refresh" || refreshing), restart };
}

export function HomeRetry() {
  const router = useRouter();
  return <LoadError onRetry={() => router.refresh()} />;
}
