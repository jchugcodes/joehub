import type { CSSProperties, ReactNode } from "react";

/** The key under a three-part gauge: a slanted swatch, the value, then the name. */
export function Legend({ items }: { items: { name: string; value: ReactNode; color: string }[] }) {
  return (
    <div className="ds-legend font-outfit tabular-nums">
      {items.map((item) => (
        <div key={item.name}>
          <b>
            <i aria-hidden="true" style={{ "--c": item.color } as CSSProperties} />
            {item.value}
          </b>
          {item.name}
        </div>
      ))}
    </div>
  );
}
