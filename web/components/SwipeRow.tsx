"use client";

import { useEffect, useRef } from "react";
import type { CSSProperties, ReactNode } from "react";
import { createSwipe } from "../lib/swipe-row.mjs";
import { Icon } from "./Icon";
import type { SwipeDelete } from "../lib/use-swipe-delete";

/**
 * TJ + GH: a list row that deletes on a swipe left (touch only). The row follows the finger, Delete shows in the gap, and
 * letting go past the threshold calls `onDelete`; a shorter swipe snaps back. Keyboard and screen-reader users use the row's own
 * Delete in its panel or sheet. It never claims a vertical drag, so scrolling is untouched.
 */
export function SwipeRow({
  onDelete,
  disabled = false,
  className,
  style,
  children,
  ...rest
}: {
  onDelete: () => void;
  disabled?: boolean;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
  "aria-current"?: "true";
  "data-selected"?: "true";
}) {
  const row = useRef<HTMLLIElement | null>(null);
  const gap = useRef<HTMLSpanElement | null>(null);
  const live = useRef({ onDelete, disabled });
  live.current = { onDelete, disabled };

  useEffect(() => {
    const el = row.current;
    const reveal = gap.current;
    if (!el || !reveal) return undefined;
    const swipe = createSwipe();
    let quiet = 0;
    const paint = (offset: number, settle: boolean) => {
      el.style.transition = settle ? "" : "none";
      el.style.transform = offset ? `translate3d(${offset}px,0,0)` : "";
      reveal.style.width = `${-offset}px`;
      reveal.style.opacity = offset ? "1" : "0";
    };
    const onStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) return swipe.cancel();
      swipe.start(event.touches[0].clientX, event.touches[0].clientY, { width: el.getBoundingClientRect().width, blocked: live.current.disabled });
    };
    const onMove = (event: TouchEvent) => {
      if (event.touches.length !== 1) return;
      const result = swipe.move(event.touches[0].clientX, event.touches[0].clientY);
      if (!result.swiping) return;
      // Horizontal and ours: keep the page from scrolling sideways.
      if (event.cancelable) event.preventDefault();
      el.dataset.swiping = "true";
      paint(result.offset, false);
    };
    const finish = (commit: boolean, swiped: boolean) => {
      delete el.dataset.swiping;
      // A swipe that ends over a button must not also tap it.
      if (swiped) {
        el.dataset.swiped = "true";
        window.clearTimeout(quiet);
        quiet = window.setTimeout(() => delete el.dataset.swiped, 400);
      }
      if (commit) {
        paint(0, false);
        live.current.onDelete();
      } else {
        paint(0, true);
      }
    };
    const onEnd = () => {
      const { commit, swiped } = swipe.end();
      finish(commit, swiped);
    };
    const onCancel = () => {
      const { swiped } = swipe.end();
      swipe.cancel();
      finish(false, swiped);
    };
    const onClick = (event: MouseEvent) => {
      if (el.dataset.swiped) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    el.addEventListener("touchstart", onStart, { passive: true });
    el.addEventListener("touchmove", onMove, { passive: false });
    el.addEventListener("touchend", onEnd, { passive: true });
    el.addEventListener("touchcancel", onCancel, { passive: true });
    el.addEventListener("click", onClick, true);
    return () => {
      window.clearTimeout(quiet);
      el.removeEventListener("touchstart", onStart);
      el.removeEventListener("touchmove", onMove);
      el.removeEventListener("touchend", onEnd);
      el.removeEventListener("touchcancel", onCancel);
      el.removeEventListener("click", onClick, true);
    };
  }, []);

  return (
    <li ref={row} data-swipe-row="true" className={`${className || ""} relative transition-transform duration-quick ease-standard motion-reduce:!transition-none`} style={{ ...style, touchAction: "pan-y" }} {...rest}>
      {children}
      {/* The gap the row leaves behind: it sits just past the row's right edge and moves with it. */}
      <span
        ref={gap}
        aria-hidden="true"
        data-swipe-delete="true"
        className="pointer-events-none absolute inset-y-0 left-full flex items-center justify-start overflow-hidden rounded-2xl bg-warn text-on-warn opacity-0"
        style={{ width: 0 }}
      >
        <span className="flex shrink-0 items-center gap-2 whitespace-nowrap px-4 text-body font-medium">
          <Icon name="trash" size={20} />
          Delete
        </span>
      </span>
    </li>
  );
}

/** The brief note after a swipe delete, with Undo. One at a time; a failed delete says so instead. */
export function UndoNote({ swipe, noun, wide }: { swipe: SwipeDelete; noun: string; wide: boolean }) {
  if (!swipe.note && !swipe.error) return null;
  return (
    <div className={`pointer-events-none fixed inset-x-0 z-40 flex flex-col items-center gap-2 px-4 ${wide ? "bottom-6" : "bottom-[calc(env(safe-area-inset-bottom)+10.5rem)]"}`}>
      {swipe.error ? (
        <p role="alert" className="reveal pointer-events-auto w-full max-w-md rounded-2xl border border-line bg-surface px-4 py-3 text-body font-medium text-warn shadow-floating">
          {swipe.error}
        </p>
      ) : null}
      {swipe.note ? (
        <div role="status" data-undo-note="true" className="reveal pointer-events-auto flex min-h-11 w-full max-w-md items-center justify-between gap-3 rounded-2xl border border-line bg-surface pl-4 text-body shadow-floating">
          <span className="min-w-0 truncate">{noun} deleted</span>
          <button type="button" onClick={swipe.undo} className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center px-4 font-medium text-accent">
            Undo
          </button>
        </div>
      ) : null}
    </div>
  );
}
