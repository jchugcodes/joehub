import type { CSSProperties } from "react";
import { tickCells } from "../lib/design-system.mjs";

export type GaugePart = { name?: string; value: number; color: string; hatch?: boolean };

/**
 * A forward-leaning gauge of separate ticks. Use brand for the part that matters and neutrals for
 * the rest; one tick per item when counting seven or fewer things. `label` is what a screen reader
 * hears, so say the numbers ("$358 safe, $440 bills, $300 set aside").
 */
export function Ticks({ parts, count = 36, height, label }: { parts: GaugePart[]; count?: number; height?: number; label: string }) {
  const cells = tickCells(parts, count);
  return (
    <div className="ds-ticks" role="img" aria-label={label} data-ticks={cells.length} style={height ? { height } : undefined}>
      {cells.map((color: string, at: number) => (
        <i key={at} style={{ "--c": color, "--i": at } as CSSProperties} />
      ))}
    </div>
  );
}
