import type { ReactNode } from "react";
import { HeroCard } from "./HeroCard";
import { Ticks } from "./Ticks";

/**
 * A quiet celebration that takes the hero's place once, for something that really happened: a week
 * under in every bucket, a goal at half or full, a debt cleared, all sorted. No confetti, never two a day.
 */
export function Moment({
  notch,
  title,
  body,
  button,
  count = 24,
  color = "var(--brand)",
  onClose,
}: {
  notch: ReactNode;
  title: string;
  body: string;
  button?: string;
  count?: number;
  color?: string;
  onClose?: () => void;
}) {
  return (
    <HeroCard notch={notch}>
      <h2 className="mb-2 mt-5 text-[40px] font-semibold leading-[42px] tracking-[-0.025em] [text-wrap:balance]">{title}</h2>
      <p className="min-h-[22px] text-[15px] leading-[22px] text-hero-muted">{body}</p>
      <Ticks height={56} count={count} parts={[{ value: 1, color }]} label={title} />
      {button ? (
        <div className="mt-5">
          <button
            type="button"
            className="ds-focus inline-flex min-h-tap items-center justify-center rounded-pill bg-on-hero px-5 font-semibold text-hero transition-transform duration-quick active:scale-[0.98] motion-reduce:active:scale-100"
            onClick={onClose}
          >
            {button}
          </button>
        </div>
      ) : null}
    </HeroCard>
  );
}
