import type { CSSProperties, ReactNode } from "react";
import { Icon } from "./Icon";

export type HeroAction = { label: string; icon?: string; onClick?: () => void };

/**
 * The one big number on a screen, in a block with the cut corner. The notch holds the clock or the
 * count ("7 days to payday"). Put one gauge inside as children. One per screen; with no number, pass
 * a headline as children instead of value.
 */
export function HeroCard({
  notch,
  label,
  value,
  caption,
  action,
  notchBg,
  children,
}: {
  notch: ReactNode;
  label?: string;
  value?: ReactNode;
  caption?: ReactNode;
  action?: HeroAction;
  /** The color behind the card, when it is not page (the notch is cut to it). */
  notchBg?: string;
  children?: ReactNode;
}) {
  return (
    <section className="hero-card font-outfit tabular-nums" style={notchBg ? ({ "--notch-bg": notchBg } as CSSProperties) : undefined}>
      <div className="hero-card-top">
        <div className="notch">{notch}</div>
        {action ? (
          <button
            type="button"
            className="ds-focus grid h-[52px] w-[52px] place-items-center rounded-pill text-on-hero"
            aria-label={action.label}
            onClick={action.onClick}
          >
            <Icon name={action.icon || "expand"} />
          </button>
        ) : null}
      </div>
      {label ? <div className="mt-3 text-[15px] leading-[22px] text-hero-muted">{label}</div> : null}
      {value != null ? <div className="-ml-[3px] mb-1 mt-1 whitespace-nowrap text-score">{value}</div> : null}
      {caption ? <div className="min-h-[22px] text-[15px] leading-[22px] text-hero-muted [&_b]:font-medium [&_b]:text-on-hero">{caption}</div> : null}
      {children}
    </section>
  );
}
