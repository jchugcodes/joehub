"use client";

import { Icon } from "./Icon";
import type { PullRefresh } from "../lib/use-pull-refresh";

/** GR: the small quiet spinner under the top edge while pulling and refreshing. Still under reduced motion: it fades, it does not slide or spin. */
export function PullSpinner({ pull }: { pull: PullRefresh }) {
  const show = pull.distance > 0 || pull.refreshing;
  if (!show) return null;
  const opacity = pull.refreshing ? 1 : Math.max(0.25, pull.progress);
  return (
    <div aria-hidden={pull.refreshing ? undefined : true} data-pull={pull.refreshing ? "refreshing" : "pulling"} className="pointer-events-none fixed inset-x-0 top-0 z-40 flex justify-center" style={{ paddingTop: "calc(env(safe-area-inset-top) + 8px)" }}>
      <span
        role={pull.refreshing ? "progressbar" : undefined}
        aria-label={pull.refreshing ? "Refreshing" : undefined}
        className="grid h-9 w-9 place-items-center rounded-full border border-line bg-surface text-muted motion-reduce:!transform-none"
        style={{ opacity, transform: pull.refreshing ? undefined : `translateY(${Math.round(pull.distance / 2)}px)` }}
      >
        <span className={pull.refreshing ? "motion-safe:animate-spin motion-reduce:animate-none" : "motion-reduce:!transform-none"} style={pull.refreshing ? undefined : { transform: `rotate(${Math.round(pull.progress * 270)}deg)` }}>
          <Icon name="refresh" size={18} />
        </span>
      </span>
    </div>
  );
}

/** GR: the desktop stand-in for the gesture. A quiet icon button in the header, shown from 1024px up. */
export function RefreshControl({ pull }: { pull: PullRefresh }) {
  return (
    <button type="button" aria-label="Refresh" aria-busy={pull.refreshing || undefined} disabled={pull.refreshing} onClick={() => void pull.refresh()} className="hidden h-11 w-11 shrink-0 items-center justify-center text-muted disabled:opacity-60 lg:inline-flex">
      <span className={pull.refreshing ? "motion-safe:animate-spin motion-reduce:animate-none" : undefined}>
        <Icon name="refresh" size={22} />
      </span>
    </button>
  );
}
