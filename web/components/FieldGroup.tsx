"use client";

import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Icon } from "./Icon";

/** Bare control inside a field row: no border or fill of its own, the row carries the structure. */
export const BARE_FIELD = "block w-full min-w-0 border-0 bg-transparent p-0 text-base text-ink outline-none placeholder:text-muted";

/** Free-text notes: four rows to start, growing with the text up to about ten lines, then it scrolls. */
export function NotesField({
  id,
  value,
  onChange,
  enterKeyHint,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  enterKeyHint?: "next" | "done";
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    // A hidden sheet measures 0; leave it at its four rows until it can be measured.
    if (el.scrollHeight > 0) el.style.height = `${el.scrollHeight}px`;
  }, [value]);
  return (
    <textarea
      ref={ref}
      id={id}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      rows={4}
      enterKeyHint={enterKeyHint}
      placeholder="Add a note"
      data-notes-field=""
      className={`${BARE_FIELD} max-h-60 resize-none overflow-y-auto py-2.5`}
    />
  );
}

/** A picked value (date, priority, status, list, section): a quiet filled well, so it reads as tappable
 *  without a border. Native pickers keep their own behavior; the iOS date fix lives in globals.css. */
export const WELL_FIELD = "block h-11 min-h-[44px] w-full min-w-0 rounded-xl border-0 bg-page px-3 text-base text-ink outline-none";

/** A raised card of rows split by hairlines. Used for the Tasks and Grocery sheets and panels. */
export function FieldGroup({ children, className = "", label }: { children: ReactNode; className?: string; label?: string }) {
  return (
    <div data-field-group={label || ""} className={`card divide-y divide-line overflow-hidden ${className}`}>
      {children}
    </div>
  );
}

/** One editable row: a small muted label over a bare control. */
export function FieldRow({ children, className = "", inline = false }: { children: ReactNode; className?: string; inline?: boolean }) {
  return <div className={`field-row min-w-0 px-4 ${inline ? "flex min-h-14 items-center gap-3 py-1.5" : "pb-2.5 pt-3"} ${className}`}>{children}</div>;
}

/** The label of an inline row: icon and name on the left, the well sits on the right. */
export const ROW_LABEL = "flex min-w-0 shrink-0 items-center gap-2 text-body text-muted";
/** The right-hand well of an inline row, the same width on every row so values line up. */
export const ROW_WELL = "ml-auto w-[9.5rem] shrink-0";

/** One fact in a detail panel: icon and label on the left, the value on the right. */
export function FactRow({ icon, label, fact, children }: { icon: string; label: string; fact: string; children: ReactNode }) {
  return (
    <div data-fact={fact} className="flex min-h-12 items-center gap-3 px-4 py-2">
      <Icon name={icon} size={18} className="shrink-0 text-muted" />
      <span className="shrink-0 text-body text-muted">{label}</span>
      <span data-fact-value="" className="ml-auto flex min-w-0 items-center justify-end gap-2 text-right text-body text-ink">
        {children}
      </span>
    </div>
  );
}

/** The quiet destructive row at the bottom of an edit sheet. It only asks; the confirm dialog deletes. */
export function DeleteRow({ onClick, disabled = false }: { onClick: () => void; disabled?: boolean }) {
  return (
    <FieldGroup className="mt-8">
      <button
        type="button"
        data-delete-row=""
        disabled={disabled}
        onClick={onClick}
        className="flex min-h-12 w-full items-center gap-3 px-4 text-left text-body text-warn disabled:opacity-40"
      >
        <Icon name="trash" size={18} className="shrink-0" />
        Delete
      </button>
    </FieldGroup>
  );
}
