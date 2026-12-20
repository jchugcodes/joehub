"use client";

import { useRef, useState, type FormEvent } from "react";
import { detroitCalendarDate } from "../lib/detroit-date.mjs";
import { ADD_KINDS as KINDS, ADD_LABEL as LABELS, addRequest } from "../lib/add.mjs";
import { Icon } from "./Icon";
import { Segmented } from "./Segmented";
import { Sheet } from "./Sheet";

export type AddKind = "Task" | "Grocery" | "Journal" | "Job";
const ADD_KINDS = KINDS as AddKind[];
const ADD_LABEL = LABELS as Record<AddKind, string>;

const PLACEHOLDER: Record<AddKind, string> = {
  Task: "Call the vet tomorrow",
  Grocery: "Oat milk, 2",
  Journal: "What happened today?",
  Job: "Lumen Labs",
};

const INPUT = "ds-focus w-full resize-none rounded-ds-md bg-well px-4 py-3 font-outfit text-ink placeholder:text-muted";

/**
 * TD: add anything from anywhere. Pick what it is, type, done. It saves through the area's own create API
 * (lib/add.mjs builds the request). Cancel and the scrim change nothing; a failed save keeps the text and says why.
 */
export function AddSheet({ onClose, onSaved }: { onClose: () => void; onSaved?: (kind: AddKind) => void }) {
  const [kind, setKind] = useState<AddKind>("Task");
  const [text, setText] = useState("");
  const [role, setRole] = useState("");
  const [dueToday, setDueToday] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const idem = useRef(globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : String(Date.now()));

  const ready = text.trim() !== "" && (kind !== "Job" || role.trim() !== "");

  async function save(event?: FormEvent) {
    event?.preventDefault();
    if (!ready || saving) return;
    setSaving(true);
    setError("");
    const request = addRequest(kind, { text, role, dueToday, today: detroitCalendarDate(Date.now()) });
    try {
      const response = await fetch(request.url, {
        method: "POST",
        headers: { "content-type": "application/json", ...(request.idempotent ? { "idempotency-key": idem.current } : {}) },
        body: JSON.stringify(request.body),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { detail?: string } | null;
        const detail = response.status === 429 ? "Too many saves at once. Try again in a minute." : response.status >= 500 || !body?.detail ? "That didn’t save. Your text is still here." : body.detail;
        setError(detail);
        setSaving(false);
        return;
      }
      setSaving(false);
      window.dispatchEvent(new CustomEvent("joehub-added", { detail: { kind } }));
      onSaved?.(kind);
      onClose();
    } catch {
      setError(navigator.onLine ? "That didn’t save. Your text is still here." : "You’re offline. Your text is still here.");
      setSaving(false);
    }
  }

  const onKey = (event: React.KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>) => {
    // Enter adds; a journal entry keeps Enter for new lines.
    if (event.key === "Enter" && !event.shiftKey && kind !== "Journal") {
      event.preventDefault();
      void save();
    }
  };

  return (
    <Sheet title="Add" onClose={onClose} frame titleClassName="min-w-0 text-section font-semibold">
      <form id="add-form" onSubmit={save} className="pb-2 pt-3 font-outfit" data-add-kind={kind}>
        <Segmented label="What to add" options={ADD_KINDS} value={kind} onChange={(next) => { setKind(next); setError(""); }} />
        <label className="sr-only" htmlFor="add-text">
          {kind === "Job" ? "Company" : kind}
        </label>
        {kind === "Job" ? (
          <>
            <input
              id="add-text"
              data-autofocus
              value={text}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={onKey}
              placeholder={PLACEHOLDER.Job}
              maxLength={80}
              autoComplete="off"
              className={`${INPUT} mt-4 min-h-[56px] text-[22px] leading-[28px]`}
            />
            <label className="sr-only" htmlFor="add-role">
              Role
            </label>
            <input
              id="add-role"
              value={role}
              onChange={(event) => setRole(event.target.value)}
              onKeyDown={onKey}
              placeholder="Product designer"
              maxLength={120}
              autoComplete="off"
              className={`${INPUT} mt-2 min-h-tap text-ui-16`}
            />
          </>
        ) : (
          <textarea
            id="add-text"
            data-autofocus
            rows={3}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={onKey}
            placeholder={PLACEHOLDER[kind]}
            maxLength={kind === "Journal" ? 5000 : 200}
            className={`${INPUT} mt-4 text-[24px] leading-[30px]`}
          />
        )}
        {kind === "Task" ? (
          <div className="mt-3 flex gap-2">
            <button
              type="button"
              aria-pressed={dueToday}
              onClick={() => setDueToday(!dueToday)}
              className={`ds-focus inline-flex min-h-tap items-center gap-2 rounded-pill px-4 font-medium ${dueToday ? "bg-ink text-on-ink" : "bg-well text-ink"}`}
            >
              <Icon name="calendar" size={18} />
              Due today
            </button>
          </div>
        ) : null}
        {error ? (
          <p role="alert" data-add-error="true" className="mt-3 flex items-start gap-2 text-ui-16 text-warn">
            <Icon name="alert" size={20} className="mt-0.5 shrink-0" />
            <span>{error}</span>
          </p>
        ) : null}
        <button
          type="submit"
          disabled={!ready || saving}
          className="ds-focus mt-5 inline-flex min-h-[56px] w-full items-center justify-center gap-2 rounded-pill bg-brand text-[17px] font-semibold text-on-brand transition-transform duration-quick active:scale-[0.98] disabled:opacity-40 motion-reduce:active:scale-100"
        >
          {saving ? "Adding…" : ADD_LABEL[kind]}
        </button>
      </form>
    </Sheet>
  );
}
