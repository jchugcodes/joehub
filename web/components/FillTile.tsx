import type { CSSProperties, ReactNode } from "react";
import { fillTileState } from "../lib/design-system.mjs";
import { Icon } from "./Icon";

/**
 * A tile that is its own chart: the color rises with `pct`. With `over`, the whole tile turns warn and
 * the icon becomes the alert. The whole tile is the button. Use a 2 by 2 grid on phones.
 */
export function FillTile({
  icon,
  name,
  value,
  sub,
  pct,
  color,
  over = false,
  onClick,
  pressed,
  label,
  data,
}: {
  icon: string;
  name: string;
  value: ReactNode;
  sub: string;
  pct: number;
  color: string;
  over?: boolean;
  onClick?: () => void;
  /** For a tile that toggles something open (aria-pressed). */
  pressed?: boolean;
  /** The tile's accessible name when its text alone is not enough. */
  label?: string;
  /** data-* attributes for the tile (tests and styling hooks). */
  data?: Record<`data-${string}`, string>;
}) {
  const state = fillTileState({ pct, color, icon, over });
  const style = { "--c": state.color, "--p": state.pct } as CSSProperties;
  const body = (
    <>
      <span className="fill-tile-fill" aria-hidden="true" />
      <span className="flex items-center gap-2 font-medium">
        <Icon name={state.icon} size={20} />
        {name}
      </span>
      <span>
        <span className="block text-figure">{value}</span>
        <span className="fill-tile-sub">{sub}</span>
      </span>
    </>
  );
  const shared = { className: "fill-tile ds-focus font-outfit tabular-nums", "data-over": state.over ? "true" : "false", style, "aria-label": label, ...data };
  return onClick ? (
    <button type="button" {...shared} aria-pressed={pressed} onClick={onClick}>
      {body}
    </button>
  ) : (
    <div {...shared}>{body}</div>
  );
}
