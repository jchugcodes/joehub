"use client";

import { useEffect, useRef, useState } from "react";
import { createTabMirror, tabMemory } from "./tab-memory.mjs";

/**
 * XL: a screen's last good data, kept in memory (lib/tab-memory.mjs) so coming back to the tab shows it at once while
 * the screen refreshes in the background. Returns what was kept for `key` when the screen mounted, or undefined on the
 * first visit in this page load (that visit goes through the skeleton gate as before). Seed the screen's state from it.
 */
export function useTabRecall<T>(key: string): T | undefined {
  const [recalled] = useState(() => tabMemory.recall(key) as T | undefined);
  return recalled;
}

/**
 * Writes the screen's data back whenever it changes and `ready` is true, so local adds, edits, and deletes are kept
 * too. Pass one memoized value: only a new value is written, never the old data under a new key.
 */
export function useTabRemember<T>(key: string, value: T, ready: boolean) {
  const mirror = useRef<ReturnType<typeof createTabMirror> | null>(null);
  if (!mirror.current) mirror.current = createTabMirror(tabMemory, undefined);
  useEffect(() => {
    mirror.current?.(key, value, ready);
  }, [key, value, ready]);
}

export { tabMemory };
