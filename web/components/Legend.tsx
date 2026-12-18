import type { CSSProperties, ReactNode } from "react";

type LegendItem = { name: string; value: ReactNode; color: string; hatch?: boolean; onClick?: () => void; label?: string };

/**
 * The key under a three-part gauge: a slanted swatch, the value, then the name. An item with `onClick` is a button
 * that opens its breakdown (`label` is what a screen reader hears).
 */
export function Legend({ items }: { items: LegendItem[] }) {
  return (
    <div className="ds-legend font-outfit tabular-nums">
      {items.map((item) => {
        const body = (
          <>
            <b>
              <i aria-hidden="true" className={item.hatch ? "ds-hatch" : undefined} style={{ "--c": item.color } as CSSProperties} />
              {item.value}
            </b>
            {item.name}
          </>
        );
        return item.onClick ? (
          <button key={item.name} type="button" className="ds-focus" aria-label={item.label} onClick={item.onClick} data-legend={item.name}>
            {body}
          </button>
        ) : (
          <div key={item.name} data-legend={item.name}>
            {body}
          </div>
        );
      })}
    </div>
  );
}
