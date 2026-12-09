"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { dayLabel } from "../lib/journal-streaks.mjs";
import { JournalStreak } from "./JournalStreak";

/**
 * LB: Joe's own free-form entries. Real data from /api/journal/notes, kept apart from the sample check-ins below
 * it and never counted toward their streak. LC: the streak card is built from these entries only. Journal itself stays hidden in production.
 */
type Entry = { id: string; text: string; createdAt: number; day: string; author: string };

const MAX_CHARS = 5000;
const AREA = "w-full rounded-2xl border border-line bg-surface px-4 py-3 text-base text-ink outline-none focus:border-2 focus:border-ink";
const BTN = "inline-flex min-h-11 items-center justify-center rounded-xl border px-4 text-body font-medium";

export function JournalNotes() {
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [writing, setWriting] = useState(false);
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const area = useRef<HTMLTextAreaElement>(null);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      const response = await fetch("/api/journal/notes", { cache: "no-store" });
      if (!response.ok) throw new Error("load");
      const body = (await response.json()) as { entries: Entry[] };
      setEntries(body.entries);
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (writing) area.current?.focus();
  }, [writing]);

  const empty = text.trim().length === 0;

  async function save() {
    if (empty || saving) return;
    setSaving(true);
    setError("");
    try {
      const response = await fetch("/api/journal/notes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text }),
      });
      if (!response.ok) {
        let detail = "";
        try {
          detail = String(((await response.json()) as { detail?: string }).detail || "");
        } catch {
          detail = "";
        }
        throw new Error(response.status === 400 && detail ? detail : "save");
      }
      const made = (await response.json()) as Entry;
      setEntries((current) => [made, ...(current || [])]);
      setText("");
      setWriting(false);
    } catch (caught) {
      const message = caught instanceof Error && caught.message !== "save" ? caught.message : "Entry wasn’t saved. Your text is still here.";
      setError(message);
    } finally {
      setSaving(false);
    }
  }

  function cancel() {
    if (saving) return;
    setText("");
    setError("");
    setWriting(false);
  }

  return (
    <section className="mx-4 mt-4" aria-label="Your entries" data-journal-notes="">
      <div className="flex min-h-11 items-center justify-between gap-3">
        <h2 className="text-ui-16 font-bold text-ink">Your entries</h2>
        {!writing ? (
          <button type="button" data-write-entry="" onClick={() => setWriting(true)} className={`${BTN} border-ink bg-ink text-page`}>
            Write an entry
          </button>
        ) : null}
      </div>

      {writing ? (
        <form
          data-composer=""
          className="card mt-2 p-4"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <label htmlFor="journal-text" className="text-ui-13 text-muted">
            What is on your mind?
          </label>
          <textarea
            id="journal-text"
            ref={area}
            value={text}
            onChange={(event) => setText(event.target.value)}
            maxLength={MAX_CHARS}
            rows={7}
            className={`${AREA} mt-2`}
          />
          {error ? (
            <p role="alert" data-composer-error="" className="mt-2 text-ui-14 text-ink">
              {error}
            </p>
          ) : null}
          <div className="mt-3 flex gap-2">
            <button type="submit" data-save-entry="" disabled={empty || saving} aria-busy={saving} className={`${BTN} flex-1 border-ink bg-ink text-page disabled:opacity-40`}>
              {saving ? "Saving…" : error ? "Retry" : "Save"}
            </button>
            <button type="button" data-cancel-entry="" onClick={cancel} disabled={saving} className={`${BTN} flex-1 border-line text-ink`}>
              Cancel
            </button>
          </div>
        </form>
      ) : null}

      {failed ? (
        <div className="card mt-2 p-4" data-notes-state="error">
          <p className="text-body font-medium text-ink">Couldn’t load your entries.</p>
          <button type="button" onClick={() => void load()} className={`${BTN} mt-3 border-line text-ink`}>
            Retry
          </button>
        </div>
      ) : entries === null ? (
        <div className="card mt-2 p-4" data-notes-state="loading" aria-busy="true" role="status">
          <div className="h-4 w-32 rounded bg-line" aria-hidden="true" />
          <div className="mt-3 h-10 rounded-xl bg-line" aria-hidden="true" />
          <span className="sr-only">Loading your entries…</span>
        </div>
      ) : entries.length === 0 ? (
        !writing ? (
          <div className="card mt-2 p-4" data-notes-state="empty">
            <p className="text-body font-medium text-ink">No entries yet</p>
            <p className="mt-1 text-ui-14 text-muted">Write whatever you want to remember. Your streak starts with your first entry. These stay separate from your nightly check-ins.</p>
          </div>
        ) : null
      ) : (
        <>
          <JournalStreak entries={entries} />
          <ul className="mt-2 space-y-2.5" data-notes-state="list">
            {entries.map((entry) => (
              <li key={entry.id} data-entry-note={entry.id} className="card p-4 text-left">
                <p className="text-ui-12 font-semibold text-muted">{dayLabel(entry.day)}</p>
                <p className="mt-1 whitespace-pre-wrap text-ui-15 text-ink [overflow-wrap:anywhere]">{entry.text}</p>
              </li>
            ))}
          </ul>
        </>
      )}

      <h2 className="mt-6 text-ui-16 font-bold text-ink">Example check-ins</h2>
      <p className="mt-1 text-ui-13 text-muted" data-demo-note="">
        Sample data to show the layout. These are not your entries and nothing here is saved.
      </p>
    </section>
  );
}
