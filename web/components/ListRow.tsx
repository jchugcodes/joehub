import type { CSSProperties, ReactNode } from "react";
import { Icon } from "./Icon";

/**
 * The one row pattern: icon, name, amount. 60px tall with a hairline between rows (the first row in a
 * group has none). `ask` outlines the icon to mark a guess that needs confirming. A ProgressBar can go
 * inside as children. One line under the name at most.
 */
export function ListRow({
  title,
  icon,
  color = "var(--ink)",
  ask = false,
  sub,
  value,
  valueClass,
  chevron = false,
  onClick,
  label,
  muted = false,
  data,
  children,
}: {
  title: string;
  icon?: string;
  color?: string;
  ask?: boolean;
  sub?: string;
  value?: ReactNode;
  valueClass?: "gain" | "warn";
  chevron?: boolean;
  onClick?: () => void;
  /** The row's accessible name when the title alone is not enough. */
  label?: string;
  /** Quiet a row that counts for nothing, such as a transaction left out of spending. */
  muted?: boolean;
  /** data-* attributes for the row (tests and styling hooks). */
  data?: Record<`data-${string}`, string>;
  children?: ReactNode;
}) {
  const valueColor = valueClass === "gain" ? "text-gain" : valueClass === "warn" ? "text-warn" : "";
  const body = (
    <>
      {icon ? (
        <span className="ds-ico" data-ask={ask ? "true" : "false"} style={{ "--c": color } as CSSProperties}>
          <Icon name={icon} size={20} />
        </span>
      ) : null}
      <span className="min-w-0 flex-1">
        <span className="flex items-center justify-between gap-3">
          <span className="truncate font-medium">{title}</span>
          {value != null ? <span className={`whitespace-nowrap font-medium ${valueColor}`}>{value}</span> : null}
        </span>
        {sub ? <span className="block truncate text-meta leading-[18px] text-muted">{sub}</span> : null}
        {children}
      </span>
      {chevron ? <Icon name="chevron" size={18} className="shrink-0 text-muted" /> : null}
    </>
  );
  const className = `ds-focus flex min-h-row w-full items-center gap-3 border-t border-line py-2 text-left font-outfit text-ui-16 leading-[22px] tabular-nums first:border-t-transparent${muted ? " opacity-55" : ""}`;
  return onClick ? (
    <button type="button" className={className} onClick={onClick} aria-label={label} {...data}>
      {body}
    </button>
  ) : (
    <div className={className} aria-label={label} {...data}>
      {body}
    </div>
  );
}
