"use client";

import { useEffect, useRef, useState } from "react";
import { txnAmount, txnLine } from "../lib/transactions-view.mjs";
import { LoadError, TextLine } from "./Skeleton";

export type ReviewRow = {
  id: string;
  payee: string;
  amountCents: number;
  date: string;
  type: string;
  meta: string;
  category: string | null;
  corrected: boolean;
  excluded?: boolean;
  original: { amountCents: number; category: string | null } | null;
};

const SWIPE = 90;
const BUTTON = "inline-flex h-11 min-w-11 flex-1 items-center justify-center rounded-2xl px-4 text-body font-medium disabled:opacity-40";

/**
 * FI: one transaction at a time. Swipe right or Looks good marks it reviewed; swipe left or Fix opens the
 * edit sheet (Transactions owns it). Arrow keys, and U or Ctrl/⌘+Z, do the same on a keyboard.
 */
export function TransactionReview({
  rows,
  loaded,
  failed,
  busy,
  error,
  canUndo,
  paused,
  offline,
  originalLine,
  onGood,
  onFix,
  onUndo,
  onRetry,
  onClose,
}: {
  rows: ReviewRow[];
  loaded: boolean;
  failed: boolean;
  busy: boolean;
  error: string;
  canUndo: boolean;
  /** The edit sheet is open: keys and swipes wait. */
  paused: boolean;
  offline: boolean;
  originalLine: (row: ReviewRow) => string;
  onGood: (row: ReviewRow) => void;
  onFix: (row: ReviewRow) => void;
  onUndo: () => void;
  onRetry: () => void;
  onClose: () => void;
}) {
  const row = rows[0] || null;
  const [dx, setDx] = useState(0);
  const start = useRef<{ x: number } | null>(null);
  // The key handler reads the latest props through this ref, so it is bound once.
  const live = useRef({ row, paused, busy, offline, canUndo, onGood, onFix, onUndo });
  live.current = { row, paused, busy, offline, canUndo, onGood, onFix, onUndo };

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const state = live.current;
      const target = event.target as HTMLElement | null;
      if (state.paused || (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
      const key = event.key.toLowerCase();
      const undo = (key === "u" && !event.metaKey && !event.ctrlKey) || ((event.metaKey || event.ctrlKey) && key === "z");
      if (undo && !event.altKey) {
        if (state.canUndo && !state.busy && !state.offline) {
          event.preventDefault();
          state.onUndo();
        }
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey || !state.row || state.busy || state.offline) return;
      if (event.key === "ArrowRight") {
        event.preventDefault();
        state.onGood(state.row);
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        state.onFix(state.row);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function down(event: React.PointerEvent) {
    if (paused || busy || offline || !row) return;
    start.current = { x: event.clientX };
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
  }
  function move(event: React.PointerEvent) {
    if (start.current) setDx(event.clientX - start.current.x);
  }
  function up(event: React.PointerEvent) {
    const begun = start.current;
    start.current = null;
    setDx(0);
    if (!begun || !row) return;
    const moved = event.clientX - begun.x;
    if (moved > SWIPE) onGood(row);
    else if (moved < -SWIPE) onFix(row);
  }
  function cancel() {
    start.current = null;
    setDx(0);
  }

  const original = row && row.corrected && row.original ? originalLine(row) : "";

  return (
    <div className="reveal px-5" data-review={!loaded ? "loading" : failed ? "error" : row ? "card" : "empty"}>
      <div className="flex items-center justify-between gap-3 pt-3">
        <button type="button" onClick={onClose} className="inline-flex min-h-11 min-w-11 items-center text-body font-medium text-accent">
          Done
        </button>
        <button type="button" onClick={onUndo} disabled={!canUndo || busy || offline} className="inline-flex min-h-11 min-w-11 items-center justify-end text-body font-medium text-accent disabled:opacity-40">
          Undo
        </button>
      </div>
      {failed ? (
        <LoadError onRetry={onRetry} />
      ) : !loaded ? (
        <div aria-busy="true" data-skeleton="review" className="mt-4 rounded-2xl border border-line p-6">
          <TextLine height={24} width={160} />
          <TextLine height={12} width={110} className="mt-4" />
        </div>
      ) : !row ? (
        <p className="py-16 text-center text-body" data-state="empty">
          All caught up
        </p>
      ) : (
        <>
          <p className="mt-2 text-meta text-muted" data-review-count="">
            {rows.length} to review
          </p>
          <div
            data-review-card={row.id}
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={cancel}
            style={{ transform: dx ? `translateX(${dx}px) rotate(${dx / 40}deg)` : undefined, touchAction: "pan-y" }}
            className={`mt-3 select-none rounded-2xl border bg-surface p-6 shadow-raised motion-safe:transition-transform motion-safe:duration-base ${dx > SWIPE ? "border-gain" : dx < -SWIPE ? "border-ink" : "border-line"}`}
          >
            <p className={`text-ui-40 font-normal tabular-nums tracking-tight ${row.amountCents > 0 ? "text-gain" : "text-ink"}`}>{txnAmount(row.amountCents)}</p>
            <p className="mt-3 truncate text-body font-medium">{row.payee}</p>
            <p className="mt-1 text-meta text-muted">{txnLine(row)}</p>
            {original ? (
              <p className="mt-1 text-meta text-muted" data-review-original="">
                Ledger had {original}
              </p>
            ) : null}
          </div>
          {error ? (
            <p role="alert" className="mt-3 text-body text-ink">
              {error}
            </p>
          ) : null}
          <div className="mt-4 flex gap-3">
            <button type="button" disabled={busy || offline} onClick={() => onFix(row)} className={`${BUTTON} border border-line text-ink`}>
              Fix
            </button>
            <button type="button" disabled={busy || offline} onClick={() => onGood(row)} className={`${BUTTON} bg-brand text-on-brand`}>
              Looks good
            </button>
          </div>
          <p className="mt-3 hidden text-center text-meta text-muted lg:block">← Fix · → Looks good · U Undo</p>
        </>
      )}
    </div>
  );
}
