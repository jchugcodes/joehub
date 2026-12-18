import type { CSSProperties } from "react";
import { clampPct } from "../lib/design-system.mjs";

/** A thin slanted bar for one row. Use the bucket's color; switch to warn only when over. */
export function ProgressBar({ pct, color = "var(--ink)", label }: { pct: number; color?: string; label?: string }) {
  const p = clampPct(pct);
  return (
    <div className="ds-bar" role="img" aria-label={label || `${Math.round(p)}%`} style={{ "--c": color, "--p": p } as CSSProperties}>
      <i />
    </div>
  );
}
