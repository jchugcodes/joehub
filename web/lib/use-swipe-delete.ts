"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPendingDelete } from "./pending-delete.mjs";

/**
 * TJ + GH: swipe to delete with Undo, shared by Tasks and Grocery. `begin(id)` hides the row at once and starts the Undo window;
 * the real DELETE (`send`) goes out when the window closes, when another delete starts, or when the page is leaving (pagehide,
 * hidden, or leaving the screen). `hidden` stays filtered out of every list, so a reload that lands in the window, or after it,
 * never shows the row again. Undo drops the delete before it is ever sent, so the item is exactly as it was.
 */
export function useSwipeDelete({ send, onDeleted, failMessage }: { send: (id: string) => Promise<boolean>; onDeleted: (id: string) => void; failMessage: string }) {
  const [hidden, setHidden] = useState<string[]>([]);
  const [note, setNote] = useState(false);
  const [error, setError] = useState("");
  const live = useRef({ send, onDeleted, failMessage });
  live.current = { send, onDeleted, failMessage };
  const errorTimer = useRef(0);
  const ctl = useRef<ReturnType<typeof createPendingDelete> | null>(null);
  if (!ctl.current) {
    ctl.current = createPendingDelete({
      send: (id: string) => live.current.send(id),
      onChange: (id: string | null) => setNote(Boolean(id)),
      onSettled: (id: string, ok: boolean) => {
        if (ok) {
          live.current.onDeleted(id);
          return;
        }
        // Not deleted: the row comes back and says so.
        setHidden((current) => current.filter((value) => value !== id));
        setError(live.current.failMessage);
        window.clearTimeout(errorTimer.current);
        errorTimer.current = window.setTimeout(() => setError(""), 5000);
      },
    });
  }

  useEffect(() => {
    const control = ctl.current!;
    const leave = () => void control.flush();
    const onVisible = () => {
      if (document.visibilityState === "hidden") leave();
    };
    window.addEventListener("pagehide", leave);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("pagehide", leave);
      document.removeEventListener("visibilitychange", onVisible);
      window.clearTimeout(errorTimer.current);
      leave();
    };
  }, []);

  const begin = useCallback((id: string) => {
    setError("");
    setHidden((current) => (current.includes(id) ? current : [...current, id]));
    ctl.current!.start(id);
  }, []);
  const undo = useCallback(() => {
    const id = ctl.current!.undo();
    if (id) setHidden((current) => current.filter((value) => value !== id));
  }, []);
  const flush = useCallback(() => ctl.current!.flush(), []);

  return { hidden, note, error, begin, undo, flush };
}

export type SwipeDelete = ReturnType<typeof useSwipeDelete>;
