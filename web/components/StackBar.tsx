import type { CSSProperties } from "react";
import { stackShares } from "../lib/design-system.mjs";
import type { GaugePart } from "./Ticks";

/** One slanted bar that shows how a whole is split. Keep the order fixed; hatch money without a job yet. */
export function StackBar({ parts, label }: { parts: GaugePart[]; label: string }) {
  return (
    <div className="ds-stackbar" role="img" aria-label={label}>
      {stackShares(parts).map((part: GaugePart & { share: number }, at: number) => (
        <i
          key={part.name || at}
          className={part.hatch ? "ds-hatch" : undefined}
          data-share={part.share.toFixed(4)}
          style={{ flex: `${part.share} 1 0`, "--c": part.color } as CSSProperties}
        />
      ))}
    </div>
  );
}
