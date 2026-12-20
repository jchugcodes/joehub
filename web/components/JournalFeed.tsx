"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { DeleteRow } from "./FieldGroup";
import { useOverlayHolds, useOverlays, useSkeletonHolds, useSkeletons } from "./LivePages";
import { ConfirmDialog, OverlayPanel } from "./OverlayPanel";
import { JournalStreak } from "./JournalStreak";
import { JournalSkeleton, LoadError, RefreshBar } from "./Skeleton";
import { useSkeletonPhase } from "./SkeletonHold";
import { dayLabel } from "../lib/journal-streaks.mjs";
import { focusReturnSelector, readOverlayHold } from "../lib/overlay-motion.mjs";
import { readSkeletonHold } from "../lib/skeleton-gate.mjs";

/**
 * Journal: the entries Joe and the bots saved (/api/journal/notes), newest first, and nothing else. LB writes a
 * new entry; LC's streak card is built from the same list. Dec 17: an entry opens in a side panel (a sheet on a
 * phone) where Joe can edit its text or delete it, his own or a bot's. Journal stays hidden in production until
 * Joe turns it on.
 */
type Entry = { id: string; text: string; createdAt: number; day: string; author: string; updatedAt?: number };
type Mode = "view" | "edit" | "delete";

const MAX_CHARS = 5000;
const AREA = "w-full rounded-2xl border border-line bg-surface px-4 py-3 text-base text-ink outline-none focus:border-2 focus:border-ink";
const BTN = "inline-flex min-h-11 items-center justify-center rounded-xl border px-4 text-body font-medium";
const TEXT_ACTION = "inline-flex min-h-11 shrink-0 items-center px-1 text-body font-medium text-accent";

function entryPath(id: string) {
  return `/journal/${encodeURIComponent(id)}`;
}

function readId(slug: string) {
  try {
    return decodeURIComponent(slug);
  } catch {
    return slug;
  }
}

function shortDate(ms: number) {
  return new Intl.DateTimeFormat("en-US", { timeZone: "America/Detroit", month: "short", day: "numeric", year: "numeric" }).format(new Date(ms));
}

async function failure(response: Response, fallback: string) {
  if (response.status !== 400) return fallback;
  try {
    const detail = String(((await response.json()) as { detail?: string }).detail || "");
    return detail || fallback;
  } catch {
    return fallback;
  }
}

function byBot(entry: Entry) {
  return Boolean(entry.author) && entry.author !== "Joe";
}

export function JournalFeed({ selectedSlug = "" }: { selectedSlug?: string }) {
  const router = useRouter();
  const params = useSearchParams();
  const overlayOn = useOverlays();
  const overlayHold = readOverlayHold(params, useOverlayHolds());
  const skeletonOn = useSkeletons();
  const holdsOn = useSkeletonHolds();
  const hold = readSkeletonHold(params, holdsOn);
  const selectedId = selectedSlug ? readId(selectedSlug) : "";

  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [wide, setWide] = useState(false);
  const [tone, setTone] = useState("");

  // The composer for writing an entry (LB).
  const [writing, setWriting] = useState(false);
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const area = useRef<HTMLTextAreaElement>(null);

  // The open entry: view, edit or the delete confirm.
  const [mode, setMode] = useState<Mode>("view");
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [panelError, setPanelError] = useState("");

  const { phase, refreshing, restart } = useSkeletonPhase(skeletonOn, hold, loading, false, failed);
  const bones = skeletonOn && (hold === "skel" || phase === "skeleton");
  const showError = hold === "error" || (failed && !loading && hold !== "empty" && hold !== "skel" && phase !== "skeleton");
  const showEmptyHold = skeletonOn && hold === "empty";
  const blocked = bones || showError || showEmptyHold;
  const panelOffline = overlayHold === "offline" || tone === "offline";

  const load = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      const response = await fetch("/api/journal/notes", { cache: "no-store" });
      if (!response.ok) throw new Error("load");
      const body = (await response.json()) as { entries: Entry[] };
      setEntries(Array.isArray(body.entries) ? body.entries : []);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    // TD: an entry saved from the Add sheet: read the list again.
    const onAdded = () => void load();
    window.addEventListener("joehub-added", onAdded);
    return () => window.removeEventListener("joehub-added", onAdded);
  }, [load]);

  useEffect(() => {
    const media = window.matchMedia("(min-width: 1024px)");
    const apply = () => setWide(media.matches);
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, []);

  useEffect(() => {
    if (!overlayOn) return;
    const onOffline = () => setTone("offline");
    const onOnline = () => setTone("");
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    if (typeof navigator !== "undefined" && navigator.onLine === false) setTone("offline");
    return () => {
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
    };
  }, [overlayOn]);

  // Back on the list after closing an entry: focus returns to the row that opened it.
  useEffect(() => {
    if (!overlayOn || selectedId || entries === null) return;
    const back = sessionStorage.getItem("joehub.journal.return");
    if (!back) return;
    const selector = focusReturnSelector(back);
    const link = selector ? document.querySelector(selector) : null;
    if (link instanceof HTMLElement) link.focus();
    sessionStorage.removeItem("joehub.journal.return");
  }, [overlayOn, selectedId, entries]);

  // A different entry (or none) resets the panel.
  useEffect(() => {
    setMode("view");
    setDraft("");
    setPanelError("");
    setBusy(false);
  }, [selectedId]);

  useEffect(() => {
    if (writing) area.current?.focus();
  }, [writing]);

  const empty = text.trim().length === 0;
  const selected = selectedId && entries ? entries.find((entry) => entry.id === selectedId) || null : null;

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
      if (!response.ok) throw new Error(await failure(response, "Entry wasn’t saved. Your text is still here."));
      const made = (await response.json()) as Entry;
      setEntries((current) => [made, ...(current || [])]);
      setText("");
      setWriting(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Entry wasn’t saved. Your text is still here.");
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

  function closeOverlay() {
    if (selectedId) sessionStorage.setItem("joehub.journal.return", selectedId);
    router.push("/journal");
  }

  function startEdit() {
    if (!selected) return;
    setDraft(selected.text);
    setPanelError("");
    setMode("edit");
  }

  function backToView() {
    if (busy) return;
    setPanelError("");
    setMode("view");
  }

  async function saveEdit() {
    if (!selected || busy || !draft.trim()) return;
    setBusy(true);
    setPanelError("");
    try {
      const response = await fetch(`/api/journal/notes/${encodeURIComponent(selected.id)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: draft }),
      });
      if (!response.ok) throw new Error(await failure(response, "Changes weren’t saved. Your text is still here."));
      const saved = (await response.json()) as Entry;
      setEntries((current) => (current || []).map((entry) => (entry.id === saved.id ? saved : entry)));
      setMode("view");
    } catch (caught) {
      setPanelError(caught instanceof Error ? caught.message : "Changes weren’t saved. Your text is still here.");
    } finally {
      setBusy(false);
    }
  }

  async function confirmDelete() {
    if (!selected || busy) return;
    setBusy(true);
    setPanelError("");
    try {
      const response = await fetch(`/api/journal/notes/${encodeURIComponent(selected.id)}`, { method: "DELETE" });
      if (!response.ok && response.status !== 404) throw new Error("delete");
      const gone = selected.id;
      setEntries((current) => (current || []).filter((entry) => entry.id !== gone));
      setBusy(false);
      setMode("view");
      router.push("/journal");
    } catch {
      setPanelError("Entry wasn’t deleted. Try again.");
      setBusy(false);
    }
  }

  const writeAction = (
    <button type="button" data-write-entry="" onClick={() => setWriting(true)} className={TEXT_ACTION}>
      Write
    </button>
  );

  const composer = writing ? (
    <form
      data-composer=""
      className="card mx-4 mt-4 p-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <label htmlFor="journal-text" className="text-ui-13 text-muted">
        What is on your mind?
      </label>
      <textarea id="journal-text" ref={area} value={text} onChange={(event) => setText(event.target.value)} maxLength={MAX_CHARS} rows={7} className={`${AREA} mt-2`} />
      {error ? (
        <p role="alert" data-composer-error="" className="mt-2 text-ui-14 text-warn">
          {error}
        </p>
      ) : null}
      <div className="mt-3 flex gap-2">
        <button type="submit" data-save-entry="" disabled={empty || saving} aria-busy={saving} className={`${BTN} flex-1 border-transparent bg-brand text-on-brand disabled:opacity-40`}>
          {saving ? "Saving…" : error ? "Retry" : "Save"}
        </button>
        <button type="button" data-cancel-entry="" onClick={cancel} disabled={saving} className={`${BTN} flex-1 border-line text-ink`}>
          Cancel
        </button>
      </div>
    </form>
  ) : null;

  const ready = entries !== null && !blocked;
  const list = (
    <div className="min-w-0" data-ready={loading || bones ? undefined : "true"}>
      <header className="relative flex items-start justify-between gap-3 px-5">
        {refreshing ? <RefreshBar /> : null}
        <div>
          <p className="text-ui-13 text-muted">Journal</p>
          <h1 className="text-ui-22 font-bold text-ink">Entries</h1>
        </div>
        {ready && entries.length > 0 && !writing ? writeAction : null}
      </header>
      {overlayOn && panelOffline ? (
        <p role="status" data-state="offline" className="mx-4 mt-3 rounded-2xl bg-table-header px-4 py-3 text-left text-body text-ink dark:bg-white/10">
          You are offline.
        </p>
      ) : null}

      <section aria-label="Your entries" data-journal-notes="" data-notes-state={blocked ? (showError ? "error" : bones ? "loading" : "empty") : failed ? "error" : entries === null ? "loading" : entries.length === 0 ? "empty" : "list"}>
        {bones ? <JournalSkeleton /> : null}
        {showError ? (
          <LoadError
            onRetry={() => {
              restart();
              void load();
            }}
          />
        ) : null}
        {showEmptyHold ? <p className="px-5 py-16 text-center text-body" data-state="empty">No entries yet</p> : null}
        {!blocked && entries === null && !failed ? (
          <p className="mt-5 px-5 text-meta text-muted" role="status">
            Loading your journal…
          </p>
        ) : null}

        {ready ? composer : null}

        {ready && entries.length === 0 && !writing ? (
          <div className="reveal mx-4 mt-4 card p-4 text-left" data-state="empty">
            <p className="text-section font-medium text-ink">No entries yet</p>
            <p className="mt-1 text-body text-muted">Write whatever you want to remember. Your streak starts with your first entry.</p>
            <button type="button" data-write-entry="" onClick={() => setWriting(true)} className={`${BTN} mt-4 w-full border-transparent bg-brand text-on-brand`}>
              Write an entry
            </button>
          </div>
        ) : null}

        {ready && entries.length > 0 ? (
          <div className="reveal mx-4 mt-2">
            <JournalStreak entries={entries} />
            <ul className="mt-2.5 space-y-2.5">
              {entries.map((entry) => (
                <li key={entry.id}>
                  <Link
                    id={entry.id}
                    href={entryPath(entry.id)}
                    scroll={false}
                    data-entry-note={entry.id}
                    className={`card block min-h-11 p-4 text-left text-ink hover:text-ink focus:text-ink${entry.id === selectedId ? " row-selected" : ""}`}
                  >
                    <span className="block text-ui-12 font-semibold text-muted">
                      {dayLabel(entry.day)}
                      {byBot(entry) ? ` · ${entry.author}` : ""}
                    </span>
                    <span className="mt-1 line-clamp-6 block whitespace-pre-wrap text-ui-15 text-ink [overflow-wrap:anywhere]">{entry.text}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>
    </div>
  );

  const detailBody = (
    <div className="px-5 py-4 text-left text-body text-ink" data-journal-detail="true">
      {overlayHold === "error" ? (
        <p role="alert" className="text-body text-ink">Couldn’t load that entry.</p>
      ) : entries === null ? (
        <p role="status" className="text-body text-muted">{failed ? "Couldn’t load that entry." : "Loading…"}</p>
      ) : !selected ? (
        <p className="text-body text-ink">That entry is not here.</p>
      ) : mode === "edit" ? (
        <form
          data-edit-form=""
          onSubmit={(event) => {
            event.preventDefault();
            void saveEdit();
          }}
        >
          <label htmlFor="journal-edit-text" className="text-ui-13 text-muted">
            {dayLabel(selected.day)}
          </label>
          <textarea
            id="journal-edit-text"
            data-autofocus=""
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            maxLength={MAX_CHARS}
            rows={10}
            className={`${AREA} mt-2`}
          />
          {panelError ? (
            <p role="alert" data-edit-error="" className="mt-2 text-ui-14 text-warn">
              {panelError}
            </p>
          ) : null}
        </form>
      ) : (
        <>
          {byBot(selected) ? (
            <p data-entry-author="" className="text-meta text-muted">
              Check-in from {selected.author}
            </p>
          ) : null}
          <p data-entry-text="" className={`${byBot(selected) ? "mt-2 " : ""}whitespace-pre-wrap text-ui-15 text-ink [overflow-wrap:anywhere]`}>
            {selected.text}
          </p>
          <p className="mt-4 text-meta text-muted" data-entry-meta="">
            Written {shortDate(selected.createdAt)}
            {selected.updatedAt ? ` · Edited ${shortDate(selected.updatedAt)}` : ""}
          </p>
          {panelOffline ? (
            <p role="status" data-state="offline" className="mt-4 rounded-2xl bg-table-header px-4 py-3 text-left text-body text-ink dark:bg-white/10">
              You are offline.
            </p>
          ) : null}
          <DeleteRow
            disabled={panelOffline}
            onClick={() => {
              setPanelError("");
              setMode("delete");
            }}
          />
        </>
      )}
    </div>
  );

  const editing = mode === "edit" || mode === "delete";
  const detailPanel = (panelWide: boolean) =>
    selectedId ? (
      <OverlayPanel
        wide={panelWide}
        depth={mode === "edit" ? 1 : 0}
        title={mode === "edit" ? "Edit entry" : selected ? dayLabel(selected.day) : "Entry"}
        onClose={closeOverlay}
        onBack={mode === "edit" ? backToView : undefined}
        form={mode === "edit"}
        confirming={mode === "delete"}
        slim={mode === "edit"}
        sheet={mode === "edit"}
        action={
          mode === "edit" ? (
            <button
              type="button"
              data-save-edit=""
              disabled={busy || !draft.trim() || panelOffline}
              className="inline-flex h-11 min-w-11 items-center justify-center bg-transparent p-0 disabled:opacity-50"
              onClick={() => void saveEdit()}
            >
              <span className="inline-flex h-8 items-center justify-center rounded-xl bg-brand px-3.5 text-body font-medium text-on-brand">{busy ? "Saving…" : "Save"}</span>
            </button>
          ) : selected && !editing ? (
            <button type="button" data-edit-entry="" disabled={panelOffline} onClick={startEdit} className={`${TEXT_ACTION} pr-3 disabled:opacity-50`}>
              Edit
            </button>
          ) : null
        }
      >
        {detailBody}
      </OverlayPanel>
    ) : null;

  return (
    <div className="min-w-0" data-layout={wide ? "panel" : "sheet"}>
      <div className={wide && overlayOn && selectedId ? "flex min-w-0 items-start gap-6" : "min-w-0"}>
        <div className="min-w-0 flex-1">{list}</div>
        {overlayOn && wide && selectedId ? detailPanel(true) : null}
      </div>
      {overlayOn && !wide && selectedId ? detailPanel(false) : null}
      {selected && mode === "delete" ? (
        <ConfirmDialog
          title="Delete this entry?"
          detail="It comes off your journal and your streak. This can’t be undone."
          error={panelError}
          confirmDisabled={busy}
          onCancel={() => {
            if (!busy) setMode("view");
          }}
          onConfirm={() => void confirmDelete()}
        />
      ) : null}
    </div>
  );
}
