"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Icon } from "../../components/Icon";
import { AreaHead, HeadButton } from "../../components/AreaHead";
import { HeroCard } from "../../components/HeroCard";
import { Notice } from "../../components/Notice";
import { Ticks } from "../../components/Ticks";
import { useOverlayHolds, useOverlays, useSkeletonHolds, useSkeletons } from "../../components/LivePages";
import { ConfirmDialog, OverlayPanel } from "../../components/OverlayPanel";
import { EditConflictNotice } from "../../components/EditConflictNotice";
import { SwipeRow, UndoNote } from "../../components/SwipeRow";
import { useSwipeDelete } from "../../lib/use-swipe-delete";
import { tabMemory, useTabRecall, useTabRemember } from "../../lib/use-tab-memory";
import { changedFields, resolveEdit } from "../../lib/live-conflict.mjs";
import { Sheet } from "../../components/Sheet";
import { BARE_FIELD, DeleteRow, FactRow, FieldGroup, FieldRow, NotesField, ROW_LABEL, ROW_WELL, WELL_FIELD } from "../../components/FieldGroup";
import { GrocerySkeleton, LoadError, RefreshBar, TextLine } from "../../components/Skeleton";
import { useSkeletonPhase } from "../../components/SkeletonHold";
import { readOverlayHold } from "../../lib/overlay-motion.mjs";
import { readSkeletonHold } from "../../lib/skeleton-gate.mjs";
import type { GroceryItem } from "../../lib/contract";
import { existingName, sectionSuggestions } from "../../lib/grocery.mjs";
import { checkedInOrder, grocerySections, groceryTally, nameList } from "../../lib/grocery-view.mjs";

const CACHE_DB = "joehub-grocery";
const CACHE_STORE = "cache";

type Draft = { name: string; quantity: string; notes: string; section: string };

function emptyDraft(): Draft {
  return { name: "", quantity: "", notes: "", section: "" };
}

type EditConflict = { kind: "changed"; latest: Draft; updatedAt: number } | { kind: "gone" };

function draftFrom(item: GroceryItem): Draft {
  return { name: item.name, quantity: item.quantity || "", notes: item.notes || "", section: item.section || "" };
}

function openCache(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(CACHE_DB, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(CACHE_STORE)) request.result.createObjectStore(CACHE_STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function readCache(): Promise<{ savedAt: number; items: GroceryItem[] } | null> {
  try {
    const db = await openCache();
    const row = await new Promise<unknown>((resolve, reject) => {
      const request = db.transaction(CACHE_STORE, "readonly").objectStore(CACHE_STORE).get("list");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    db.close();
    if (!row || typeof row !== "object") return null;
    const parsed = row as { savedAt?: unknown; items?: unknown };
    if (typeof parsed.savedAt !== "number" || !Array.isArray(parsed.items)) return null;
    return { savedAt: parsed.savedAt, items: parsed.items as GroceryItem[] };
  } catch {
    return null;
  }
}

// XL: the list kept in memory between tab switches (lib/tab-memory.mjs), alongside the offline copy above.
const MEMORY_KEY = "grocery";

type GroceryMemory = { items: GroceryItem[]; savedAt: number | null };

async function writeCache(items: GroceryItem[], savedAt: number) {
  // Every write here is the whole list, so the in-memory copy follows it, even after the screen is gone.
  tabMemory.revise(MEMORY_KEY, (kept: GroceryMemory) => ({ ...kept, items, savedAt }));
  try {
    const db = await openCache();
    await new Promise<void>((resolve, reject) => {
      const request = db.transaction(CACHE_STORE, "readwrite").objectStore(CACHE_STORE).put({ savedAt, items }, "list");
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
    db.close();
  } catch {
    // A blocked cache still leaves the on-screen list readable.
  }
}

function newKey() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `key-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function formatDetroit(ms: number) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Detroit",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(ms);
}

export default function GroceryPage() {
  const search = useSearchParams();
  const skeletonOn = useSkeletons();
  const holdsOn = useSkeletonHolds();
  const hold = readSkeletonHold(search, holdsOn);
  const overlayOn = useOverlays();
  const overlayHold = readOverlayHold(search, useOverlayHolds());
  const recalled = useTabRecall<GroceryMemory>(MEMORY_KEY);
  const [mode, setMode] = useState<"loading" | "ready" | "error">(recalled ? "ready" : "loading");
  const [rawItems, setItems] = useState<GroceryItem[]>(() => recalled?.items ?? []);
  const [reloading, setReloading] = useState(false);
  const [offline, setOffline] = useState(false);
  const [link, setLink] = useState<"live" | "offline" | "reconnecting" | "back">("live");
  const [savedAt, setSavedAt] = useState<number | null>(recalled?.savedAt ?? null);
  const [sheet, setSheet] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [nameError, setNameError] = useState("");
  const [quantityError, setQuantityError] = useState("");
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);
  const [checkNotice, setCheckNotice] = useState(false);
  const [listError, setListError] = useState("");
  const [wide, setWide] = useState(false);
  const downRef = useRef(false);
  const savingRef = useRef(false);
  const togglingRef = useRef(0);
  const idemRef = useRef("");
  const loadGen = useRef(0);
  // GH: a swipe-deleted item is hidden at once and its DELETE waits for the Undo window. Every list below reads `items`, which never includes it.
  const swipe = useSwipeDelete({
    failMessage: "Couldn't delete this item. It is still here.",
    send: async (id) => {
      // Discard any read already in flight, so it can't bring the item back.
      loadGen.current += 1;
      try {
        const response = await fetch(`/api/grocery/${id}`, { method: "DELETE", keepalive: true });
        return response.ok || response.status === 404;
      } catch {
        return false;
      }
    },
    onDeleted: (id) => {
      setItems((current) => current.filter((row) => row.id !== id));
      tabMemory.revise(MEMORY_KEY, (kept: GroceryMemory) => ({ ...kept, items: kept.items.filter((row) => row.id !== id) }));
      // Outside the state update, so it still runs if the page was left during the Undo window.
      void readCache().then((snap) => {
        if (snap) return writeCache(snap.items.filter((row) => row.id !== id), Date.now());
      });
    },
  });
  const items = useMemo(() => (swipe.hidden.length ? rawItems.filter((item) => !swipe.hidden.includes(item.id)) : rawItems), [rawItems, swipe.hidden]);
  const kept = useMemo<GroceryMemory>(() => ({ items, savedAt }), [items, savedAt]);
  useTabRemember(MEMORY_KEY, kept, mode === "ready");
  const [conflict, setConflict] = useState<EditConflict | null>(null);
  const editRef = useRef({ open: false, id: "", draft: emptyDraft(), base: emptyDraft(), baseAt: 0 });
  const seenRef = useRef(false);
  const skeletonRef = useRef(false);
  skeletonRef.current = skeletonOn;
  const { phase, refreshing, restart } = useSkeletonPhase(skeletonOn, hold, mode === "loading", mode === "ready" && items.length > 0, mode === "error");
  const bones = skeletonOn && (hold === "skel" || phase === "skeleton");
  // A failed load ends the skeleton first (after its minimum), so the error replaces it in place.
  const showError = skeletonOn && (hold === "error" || (mode === "error" && hold !== "empty" && hold !== "skel" && phase !== "skeleton"));
  const showEmptyHold = skeletonOn && hold === "empty";
  const blocked = bones || showError || showEmptyHold;

  const showCached = useCallback((snap: { savedAt: number; items: GroceryItem[] } | null) => {
    if (snap) {
      setItems(snap.items);
      setSavedAt(snap.savedAt);
      setMode("ready");
    }
    downRef.current = true;
    setOffline(true);
    setLink("offline");
  }, []);

  // GF: a fresh list arrived while an edit is open. Never touch the draft unless there is nothing unsaved.
  const reconcileEdit = useCallback((fresh: GroceryItem[]) => {
    const edit = editRef.current;
    if (!edit.open || !edit.id) return;
    const server = fresh.find((item) => item.id === edit.id) || null;
    const serverDraft = server ? draftFrom(server) : null;
    const verdict = resolveEdit({ base: edit.base, baseUpdatedAt: edit.baseAt, draft: edit.draft, server: serverDraft, serverUpdatedAt: server?.updatedAt ?? 0 });
    if (verdict === "gone") setConflict({ kind: "gone" });
    else if (server && serverDraft && verdict === "conflict") setConflict({ kind: "changed", latest: serverDraft, updatedAt: server.updatedAt });
    else if (server && serverDraft && (verdict === "refresh" || verdict === "rebase")) {
      if (verdict === "refresh") setDraft(serverDraft);
      edit.base = serverDraft;
      edit.baseAt = server.updatedAt;
      setConflict(null);
    }
  }, []);

  const load = useCallback(async (quiet = false) => {
    const gen = ++loadGen.current;
    const showBar = !quiet && seenRef.current && skeletonRef.current;
    if (showBar) setReloading(true);
    try {
      const response = await fetch("/api/grocery", { cache: "no-store" });
      if (!response.ok) throw new Error(String(response.status));
      const body = (await response.json()) as unknown;
      if (!Array.isArray(body)) throw new Error("grocery");
      if (gen !== loadGen.current) return;
      const next = body as GroceryItem[];
      const at = Date.now();
      await writeCache(next, at);
      setItems(next);
      setSavedAt(at);
      reconcileEdit(next);
      const recovered = downRef.current;
      downRef.current = false;
      setOffline(false);
      setLink(recovered ? "back" : "live");
      setMode("ready");
      seenRef.current = true;
    } catch {
      if (gen !== loadGen.current) return;
      // A quiet read that fails changes nothing; only a real load or an offline event switches to the cache.
      if (quiet) return;
      const snap = await readCache();
      showCached(snap);
      // A list already on screen (kept from an earlier visit, say) stays up; only a first load that fails shows the error.
      if (!snap) setMode((current) => (current === "ready" ? current : "error"));
    } finally {
      if (showBar) setReloading(false);
    }
  }, [showCached, reconcileEdit]);

  useEffect(() => {
    void load();
    const onFocus = () => void load();
    const onOffline = () => {
      void readCache().then(showCached);
    };
    const onOnline = () => {
      if (!downRef.current) return;
      setLink("reconnecting");
      void load();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    // TD: something saved from the Add sheet: read the list again.
    const onAdded = () => void load();
    window.addEventListener("focus", onFocus);
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    window.addEventListener("joehub-added", onAdded);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("joehub-added", onAdded);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load, showCached]);

  editRef.current.open = sheet && Boolean(editingId);
  editRef.current.id = editingId || "";
  editRef.current.draft = draft;
  useEffect(() => {
    if (!sheet || !editingId) setConflict(null);
  }, [sheet, editingId]);

  function keepMine() {
    if (conflict?.kind !== "changed") return;
    editRef.current.base = conflict.latest;
    editRef.current.baseAt = conflict.updatedAt;
    setConflict(null);
  }

  function loadLatest() {
    if (conflict?.kind !== "changed") return;
    editRef.current.base = conflict.latest;
    editRef.current.baseAt = conflict.updatedAt;
    setDraft(conflict.latest);
    setConflict(null);
  }

  useEffect(() => {
    if (!offline) return undefined;
    let stopped = false;
    let timer = 0;
    let delay = 2000;
    const probe = async () => {
      if (stopped) return;
      setLink("reconnecting");
      let reachable = false;
      try {
        const response = await fetch("/api/health", { cache: "no-store" });
        reachable = response.ok;
      } catch {
        reachable = false;
      }
      if (stopped) return;
      if (reachable) await load();
      else setLink("offline");
      if (stopped) return;
      timer = window.setTimeout(() => void probe(), delay);
      delay = Math.min(delay * 2, 15000);
    };
    timer = window.setTimeout(() => void probe(), delay);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [offline, load]);

  useEffect(() => {
    const query = window.matchMedia("(min-width: 1024px)");
    const apply = () => setWide(query.matches);
    apply();
    query.addEventListener("change", apply);
    return () => query.removeEventListener("change", apply);
  }, []);

  useEffect(() => {
    if (offline) return;
    setCheckNotice(false);
  }, [offline]);

  useEffect(() => {
    if (link !== "back") return undefined;
    const timer = window.setTimeout(() => setLink("live"), 3000);
    return () => window.clearTimeout(timer);
  }, [link]);

  function openAdd() {
    if (offline || mode !== "ready") return;
    idemRef.current = newKey();
    setEditingId(null);
    setConfirmDelete(false);
    setDraft(emptyDraft());
    setNameError("");
    setQuantityError("");
    setFormError("");
    setSheet(true);
  }

  function openItem(item: GroceryItem) {
    if (offline || mode !== "ready") return;
    setSelectedId(item.id);
    setSheet(false);
    setConfirmDelete(false);
    setNameError("");
    setQuantityError("");
    setFormError("");
  }

  function closeForm() {
    setSheet(false);
    setConfirmDelete(false);
    setNameError("");
    setQuantityError("");
    setFormError("");
  }

  function closeOverlay() {
    setSelectedId("");
    setSheet(false);
    setEditingId(null);
    setConfirmDelete(false);
    setNameError("");
    setQuantityError("");
    setFormError("");
    setDraft(emptyDraft());
  }

  function openEdit(item: GroceryItem) {
    if (offline || mode !== "ready" || overlayHold === "offline") return;
    setEditingId(item.id);
    setConfirmDelete(false);
    const opened = draftFrom(item);
    setDraft(opened);
    editRef.current.base = opened;
    editRef.current.baseAt = item.updatedAt;
    setConflict(null);
    setNameError("");
    setQuantityError("");
    setFormError("");
    if (overlayOn) {
      setSelectedId(item.id);
      window.setTimeout(() => setSheet(true), 0);
      return;
    }
    setSheet(true);
  }

  function cancel() {
    if (savingRef.current) return;
    setConfirmDelete(false);
    setSheet(false);
    if (!overlayOn) setEditingId(null);
    setNameError("");
    setQuantityError("");
    setFormError("");
    if (!overlayOn) setDraft(emptyDraft());
  }

  useEffect(() => {
    if (!confirmDelete && !confirmClear) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || savingRef.current) return;
      event.preventDefault();
      event.stopPropagation();
      setConfirmDelete(false);
      setConfirmClear(false);
      setFormError("");
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [confirmDelete, confirmClear]);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (savingRef.current || offline) return;
    if (editingId && conflict?.kind === "gone") return;
    const name = draft.name.trim();
    if (!name) {
      setNameError("Enter a name.");
      setFormError("");
      document.getElementById("grocery-name")?.focus();
      return;
    }
    savingRef.current = true;
    loadGen.current += 1;
    setSaving(true);
    setNameError("");
    setQuantityError("");
    setFormError("");
    const editing = editingId;
    const payload: Record<string, string> = editing
      ? { name, quantity: draft.quantity.trim(), notes: draft.notes.trim(), section: draft.section.trim() }
      : { name };
    if (editing) {
      // Send only what was changed, so a change made elsewhere to another field is not written over.
      const changed = new Set(changedFields(editRef.current.base, draft));
      if (changed.size) for (const key of Object.keys(payload)) if (!changed.has(key)) delete payload[key];
    }
    if (!editing) {
      if (draft.quantity.trim()) payload.quantity = draft.quantity.trim();
      if (draft.notes.trim()) payload.notes = draft.notes.trim();
      if (draft.section.trim()) payload.section = draft.section.trim();
    }
    try {
      const response = await fetch(editing ? `/api/grocery/${editing}` : "/api/grocery", {
        method: editing ? "PATCH" : "POST",
        headers: editing
          ? { "content-type": "application/json" }
          : { "content-type": "application/json", "idempotency-key": idemRef.current },
        body: JSON.stringify(payload),
      });
      const body = (await response.json().catch(() => null)) as { detail?: string; field?: string; id?: string } | null;
      if (response.status === 400 && body?.field === "name") {
        setNameError(body.detail || "Enter a name.");
        document.getElementById("grocery-name")?.focus();
        return;
      }
      if (response.status === 400 && body?.field === "quantity") {
        setQuantityError(body.detail || "Enter a valid quantity.");
        return;
      }
      if (!response.ok || !body || typeof body.id !== "string") {
        setFormError(editing ? "Couldn't save these edits." : "Couldn't save this item.");
        return;
      }
      const item = body as GroceryItem;
      const next = [...items.filter((row) => row.id !== item.id), item];
      setItems(next);
      await writeCache(next, Date.now());
      setSheet(false);
      setEditingId(null);
      setSelectedId("");
      setDraft(emptyDraft());
      void load();
    } catch {
      setFormError(editing ? "Couldn't save these edits." : "Couldn't save this item.");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  async function toggle(item: GroceryItem) {
    if (offline || mode !== "ready") {
      setCheckNotice(true);
      return;
    }
    setListError("");
    const path = item.checked ? "uncheck" : "check";
    // Hold the poll off and discard any read already in flight, so it can't put the old tick back.
    togglingRef.current += 1;
    loadGen.current += 1;
    try {
      const response = await fetch(`/api/grocery/${item.id}/${path}`, { method: "POST" });
      const body = (await response.json().catch(() => null)) as GroceryItem | null;
      if (!response.ok || !body || typeof body.id !== "string") {
        setListError("Couldn't update this item.");
        return;
      }
      setItems((current) => current.map((row) => (row.id === body.id ? body : row)));
      loadGen.current += 1;
      void load(true);
    } catch {
      setListError("Couldn't update this item.");
    } finally {
      togglingRef.current -= 1;
    }
  }

  async function clearChecked() {
    if (savingRef.current || offline) {
      if (offline) setCheckNotice(true);
      return;
    }
    savingRef.current = true;
    loadGen.current += 1;
    setSaving(true);
    setFormError("");
    try {
      // A swipe delete still in its Undo window goes out first, so the bulk clear and the delete never cross.
      await swipe.flush();
      loadGen.current += 1;
      const response = await fetch("/api/grocery/clear-checked", { method: "POST" });
      const body = (await response.json().catch(() => null)) as { deleted?: number; ids?: string[] } | null;
      if (!response.ok || !body || !Array.isArray(body.ids)) {
        setFormError("Couldn't remove checked items.");
        return;
      }
      const gone = new Set(body.ids);
      setItems((current) => current.filter((row) => !gone.has(row.id)));
      const snap = await readCache();
      if (snap) await writeCache(snap.items.filter((row) => !gone.has(row.id)), Date.now());
      setConfirmClear(false);
      void load();
    } catch {
      setFormError("Couldn't remove checked items.");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  async function removeItem() {
    if (savingRef.current || offline || !editingId) return;
    savingRef.current = true;
    loadGen.current += 1;
    setSaving(true);
    setFormError("");
    const id = editingId;
    try {
      const response = await fetch(`/api/grocery/${id}`, { method: "DELETE" });
      const body = (await response.json().catch(() => null)) as { deleted?: boolean } | null;
      if (!response.ok || !body?.deleted) {
        setFormError("Couldn't delete this item.");
        return;
      }
      const next = rawItems.filter((row) => row.id !== id);
      setItems(next);
      await writeCache(next, Date.now());
      setConfirmDelete(false);
      setSheet(false);
      setEditingId(null);
      setSelectedId("");
      setDraft(emptyDraft());
      void load();
    } catch {
      setFormError("Couldn't delete this item.");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  const sections = useMemo(() => grocerySections(items) as { label: string; items: GroceryItem[]; left: number }[], [items]);
  const suggestions = useMemo(() => sectionSuggestions(items) as string[], [items]);
  const hint = existingName(items, draft.name, editingId || "");
  const tally = groceryTally(items) as { total: number; checked: number; left: number };
  const checkedItems = checkedInOrder(items) as GroceryItem[];
  const checkedCount = checkedItems.length;
  const checkedNames = nameList(checkedItems.map((item) => item.name));
  const addDisabled = offline || mode !== "ready";
  const saveDisabled = offline || saving || (Boolean(editingId) && conflict?.kind === "gone");
  const selectedItem = items.find((item) => item.id === selectedId) || null;
  const panelOffline = overlayOn && (overlayHold === "offline" || offline);
  const panelOpen = overlayOn && (Boolean(selectedItem) || (sheet && Boolean(editingId)));
  const listCard = "overflow-hidden rounded-card bg-surface shadow-raised";

  function askClear() {
    if (offline) {
      setCheckNotice(true);
      return;
    }
    setFormError("");
    setConfirmClear(true);
  }

  const banners = (
    <>
      {link === "offline" && savedAt ? (
        <p role="status" data-offline="true" data-link="offline" className="mx-5 mt-3 flex items-start gap-3 rounded-card bg-surface px-4 py-3 font-medium text-ink shadow-floating">
          <Icon name="offline" size={20} className="mt-0.5 shrink-0" />
          <span>
            Offline
            <span className="mt-0.5 block text-meta font-normal text-muted">Last updated {formatDetroit(savedAt)}</span>
            <span className="block text-meta font-normal text-muted">America/Detroit</span>
          </span>
        </p>
      ) : null}
      {link === "reconnecting" ? (
        <p role="status" data-offline="true" data-link="reconnecting" className="mx-5 mt-3 rounded-card bg-[color-mix(in_srgb,var(--warn)_14%,var(--surface))] px-4 py-3 font-medium text-ink shadow-floating">
          Reconnecting…
        </p>
      ) : null}
      {link === "back" ? (
        <p role="status" data-link="back" className="mx-5 mt-3 flex items-center justify-between gap-3 rounded-card bg-surface py-1 pl-4 pr-1 font-medium text-ink shadow-floating">
          <span>Back online</span>
          <button type="button" className="ds-focus pointer-events-auto min-h-11 rounded-pill px-3 text-meta font-medium text-muted" onClick={() => setLink("live")}>
            Dismiss
          </button>
        </p>
      ) : null}
    </>
  );

  return (
    <div data-ready={mode === "loading" || (skeletonOn && phase === "skeleton" && hold !== "skel") ? undefined : "true"} data-layout={wide ? "panel" : "sheet"} className={`grocery-type ${wide ? "flex min-w-0 items-start gap-6 pr-5" : "min-w-0"}`}>
      <div className={`relative min-w-0 flex-1 ${wide ? "max-w-[600px]" : ""}`}>
        <AreaHead title="Grocery" bar={skeletonOn && (reloading || refreshing) ? <RefreshBar /> : null}>
          {checkedCount > 0 ? (
            <button type="button" data-clear-checked="" aria-disabled={offline || undefined} onClick={askClear} className="ds-focus inline-flex min-h-11 items-center rounded-pill px-3 font-semibold text-accent">
              Clear {checkedCount}
            </button>
          ) : null}
          <HeadButton icon="plus" label="Add an item" onClick={openAdd} disabled={addDisabled} />
        </AreaHead>
        {/* The connection notes float over the top of the list, so the rows never move under a thumb. */}
        <div className="pointer-events-none absolute inset-x-0 top-[48px] z-20">{banners}</div>
        {checkNotice ? (
          <p role="status" data-check-notice="true" className="relative z-30 mx-5 mt-3 flex items-center gap-2 rounded-card bg-surface px-4 py-3 font-medium shadow-raised">
            <Icon name="offline" size={18} className="shrink-0" />
            Can't check off offline
          </p>
        ) : null}
        {listError ? (
          <p role="alert" className="relative z-30 mx-5 mt-3 flex items-center gap-2 text-meta font-medium text-warn">
            <Icon name="alert" size={16} className="shrink-0" />
            {listError}
          </p>
        ) : null}
        {bones ? <GrocerySkeleton /> : null}
        {showError ? <LoadError onRetry={() => { setMode("loading"); restart(); void load(); }} /> : null}
        {showEmptyHold ? <p className="px-5 py-16 text-center text-body" data-state="empty">No items.</p> : null}
        {!blocked && mode === "loading" && !skeletonOn ? (
          <p className="mt-5 px-5 text-meta text-muted" role="status">
            Loading the list…
          </p>
        ) : null}
        {!blocked && mode === "error" && !skeletonOn ? (
          <div className="reveal mt-3 px-5" data-state="error">
            <Notice tone="warn" icon="alert" title="Grocery didn’t load" body="Your list is safe. Try again in a moment." action="Retry" onAction={() => void load()} />
          </div>
        ) : null}
        {!blocked && mode === "ready" && items.length === 0 ? (
          <div className="reveal mt-3 px-5" data-empty="true">
            <div className="rounded-card bg-surface p-5 shadow-raised" data-notice="plain">
              <span className="text-ink" data-empty-icon="true">
                <Icon name="groceries" size={28} />
              </span>
              <h2 className="mt-3 text-section font-semibold">No items</h2>
              <p className="mt-1 text-muted">The list is empty.</p>
            </div>
          </div>
        ) : null}
        {!blocked && mode === "ready" && items.length > 0 ? (
          <div className="reveal mt-2 space-y-3 px-5" data-reveal="grocery">
            <div data-grocery-hero="" data-left={tally.left} data-in-cart={tally.checked}>
              <HeroCard
                notch={
                  <>
                    <b>{tally.checked}</b> in the cart
                  </>
                }
                label="To get"
                value={tally.left}
              >
                <Ticks
                  count={Math.min(40, Math.max(8, tally.total * 3))}
                  height={26}
                  label={`${tally.checked} of ${tally.total} in the cart`}
                  parts={[
                    { value: tally.checked, color: "var(--brand)" },
                    { value: tally.left, color: "var(--hero-low)" },
                  ]}
                />
              </HeroCard>
            </div>
            {sections.map((group) => (
              <section key={group.label} aria-label={group.label} data-section-left={group.left}>
                <h2 className="flex min-h-tap items-center justify-between text-section font-semibold">
                  <span>{group.label}</span>
                  <span className="font-medium text-muted">{group.left || <Icon name="check" size={18} />}</span>
                </h2>
                <ul className={listCard}>
                  {group.items.map((item: GroceryItem) => {
                    const quantity = item.quantity?.trim() || "";
                    const selected = overlayOn && wide && item.id === selectedId;
                    return (
                      <SwipeRow
                        key={item.id}
                        disabled={offline || mode !== "ready"}
                        onDelete={() => {
                          if (selectedId === item.id) setSelectedId("");
                          swipe.begin(item.id);
                        }}
                        aria-current={selected ? "true" : undefined}
                        data-selected={selected ? "true" : undefined}
                        className="flex min-w-0 items-stretch pl-4 pr-1 before:pointer-events-none before:absolute before:inset-x-4 before:top-0 before:h-px before:bg-line first:before:hidden"
                        style={{ backgroundColor: selected ? "var(--selected-row)" : "var(--surface)", ...(selected ? { boxShadow: "inset 0 0 0 1px var(--selected-row-line)" } : {}) }}
                      >
                        {/* The whole row is the checkbox, for one hand in the store. The small button at the end opens the item. */}
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={item.checked ? "true" : "false"}
                          aria-label={item.checked ? `Uncheck ${item.name}` : `Check ${item.name}`}
                          className="ds-focus flex min-h-row min-w-0 flex-1 items-center gap-3 rounded-ds-sm py-2 text-left"
                          onClick={() => void toggle(item)}
                        >
                          <span className="ds-check" data-on={item.checked ? "true" : "false"} aria-hidden="true">
                            <Icon name="check" size={16} strokeWidth={3} />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span data-item-name="" className={`block text-ui-17 font-medium leading-[22px] [overflow-wrap:anywhere] ${item.checked ? "text-muted line-through" : ""}`}>
                              {item.name}
                            </span>
                            {item.notes ? <span className="block truncate text-meta leading-[18px] text-muted">{item.notes}</span> : null}
                          </span>
                          {quantity ? (
                            <span data-item-quantity="" className={`max-w-[38%] shrink-0 truncate text-right tabular-nums ${item.checked ? "text-muted" : "text-muted-strong"}`}>
                              {quantity}
                            </span>
                          ) : null}
                        </button>
                        <button
                          type="button"
                          data-item-id={item.id}
                          className="ds-focus grid w-11 shrink-0 place-items-center rounded-pill text-muted disabled:opacity-50"
                          aria-label={`Edit ${item.name}`}
                          disabled={offline}
                          onClick={() => (overlayOn ? openItem(item) : openEdit(item))}
                        >
                          <Icon name="more" size={20} />
                        </button>
                      </SwipeRow>
                    );
                  })}
                </ul>
              </section>
            ))}
          </div>
        ) : null}
      </div>
      {wide && !sheet && !panelOpen ? (
        <aside className="mt-[52px] h-fit w-[360px] shrink-0 rounded-card bg-surface p-5 shadow-raised" data-item-aside="">
          <Icon name="groceries" size={28} className="text-muted" />
          <h2 className="mt-3 text-section font-semibold text-muted">Select an item</h2>
        </aside>
      ) : null}
      {(() => {
        const itemForm = (
          <form id="grocery-form" className="space-y-4" onSubmit={save}>
            {conflict ? (
              <EditConflictNotice kind={conflict.kind} noun="item" onKeep={keepMine} onLatest={loadLatest} onClose={() => { cancel(); setSelectedId(""); }} />
            ) : null}
            <FieldGroup label="what">
              <FieldRow>
                <label className="block text-meta text-muted" htmlFor="grocery-name">
                  Name
                </label>
                <input
                  id="grocery-name"
                  value={draft.name}
                  data-autofocus=""
                  aria-required="true"
                  aria-invalid={nameError ? true : undefined}
                  aria-describedby={nameError ? "grocery-name-error" : hint ? "grocery-duplicate" : undefined}
                  placeholder="What do you need?"
                  inputMode="text"
                  enterKeyHint="next"
                  onBlur={() => {
                    if (!draft.name.trim()) setNameError("Enter a name.");
                  }}
                  onChange={(event) => {
                    setDraft({ ...draft, name: event.target.value });
                    if (nameError) setNameError("");
                  }}
                  className={`h-11 min-h-[44px] font-medium ${BARE_FIELD}`}
                  autoComplete="off"
                />
                {nameError ? <p id="grocery-name-error" role="alert" className="pb-1.5 text-meta font-medium text-warn">{nameError}</p> : null}
                {hint ? <p id="grocery-duplicate" className="pb-1.5 text-meta text-muted">{hint} is already on the list</p> : null}
              </FieldRow>
              <FieldRow>
                <label className="block text-meta text-muted" htmlFor="grocery-notes">
                  Notes
                </label>
                <NotesField id="grocery-notes" value={draft.notes} onChange={(notes) => setDraft({ ...draft, notes })} enterKeyHint="done" />
              </FieldRow>
            </FieldGroup>
            <FieldGroup label="amount">
              <FieldRow inline>
                <label className={ROW_LABEL} htmlFor="grocery-quantity">
                  <Icon name="hash" size={18} />
                  Quantity
                </label>
                <div className={ROW_WELL}>
                  <input
                    id="grocery-quantity"
                    value={draft.quantity}
                    inputMode="numeric"
                    enterKeyHint="next"
                    placeholder="None"
                    aria-invalid={quantityError ? true : undefined}
                    aria-describedby={quantityError ? "grocery-quantity-error" : undefined}
                    onChange={(event) => {
                      setDraft({ ...draft, quantity: event.target.value });
                      if (quantityError) setQuantityError("");
                    }}
                    className={`${WELL_FIELD} placeholder:text-muted ${quantityError ? "ring-1 ring-inset ring-[var(--warn)]" : ""}`}
                    autoComplete="off"
                  />
                </div>
              </FieldRow>
              <FieldRow inline>
                <label className={ROW_LABEL} htmlFor="grocery-section">
                  <Icon name="aisle" size={18} />
                  Section
                </label>
                <div className={ROW_WELL}>
                  <select
                    id="grocery-section"
                    value={draft.section}
                    onChange={(event) => setDraft({ ...draft, section: event.target.value })}
                    className={WELL_FIELD}
                  >
                    <option value="">None</option>
                    {suggestions.map((section) => (
                      <option key={section} value={section}>
                        {section}
                      </option>
                    ))}
                    {draft.section && !suggestions.includes(draft.section) ? <option value={draft.section}>{draft.section}</option> : null}
                  </select>
                </div>
              </FieldRow>
            </FieldGroup>
            {quantityError ? <p id="grocery-quantity-error" role="alert" className="text-meta font-medium text-warn">{quantityError}</p> : null}
            {formError ? (
              <p role="alert" className="text-meta font-medium text-warn">
                {formError}
              </p>
            ) : null}
            {editingId && !wide && !overlayOn ? <DeleteRow onClick={() => setConfirmDelete(true)} disabled={offline || saving} /> : null}
          </form>
        );
        const statusColor = selectedItem?.checked ? "var(--status-done)" : "var(--status-todo)";
        const statusLabel = selectedItem?.checked ? "Checked" : "To get";
        const overlayBody = overlayHold === "error" ? (
          <LoadError onRetry={() => void load()} />
        ) : overlayHold === "skel" ? (
          <div data-skeleton="item" aria-busy="true" className="px-5 py-4">
            <TextLine height={24} width={180} />
            <TextLine height={12} width={120} className="mt-3" />
            <TextLine height={13} width={160} className="mt-3" />
          </div>
        ) : sheet && editingId ? (
          <div className="px-5 py-4">
            {itemForm}
            <DeleteRow onClick={() => { if (!panelOffline) setConfirmDelete(true); }} disabled={panelOffline} />
          </div>
        ) : selectedItem ? (
          <div className="space-y-4 px-5 py-4" data-item-detail="true">
            <FieldGroup label="facts">
              <FactRow icon="check-square" label="Status" fact="status">
                <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: statusColor }} />
                <span data-status={statusLabel} className="font-medium">{statusLabel}</span>
              </FactRow>
              {selectedItem.quantity?.trim() ? (
                <FactRow icon="hash" label="Quantity" fact="quantity">
                  <span className="truncate">{selectedItem.quantity.trim()}</span>
                </FactRow>
              ) : null}
              {selectedItem.section?.trim() ? (
                <FactRow icon="aisle" label="Section" fact="section">
                  <span className="truncate">{selectedItem.section.trim()}</span>
                </FactRow>
              ) : null}
            </FieldGroup>
            {overlayHold === "empty" ? (
              <FieldGroup label="notes">
                <p className="px-4 py-3 text-body text-muted" data-state="empty">No notes.</p>
              </FieldGroup>
            ) : selectedItem.notes ? (
              <FieldGroup label="notes">
                <div className="px-4 py-3" data-fact="notes">
                  <p className="flex items-center gap-1.5 text-meta text-muted">
                    <Icon name="note" size={14} />
                    Notes
                  </p>
                  <p className="mt-1 whitespace-pre-wrap break-words text-body text-ink">{selectedItem.notes}</p>
                </div>
              </FieldGroup>
            ) : null}
            <button
              type="button"
              disabled={panelOffline}
              onClick={() => { if (!panelOffline) void toggle(selectedItem); }}
              className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-ink px-4 text-body font-medium text-page disabled:opacity-40"
            >
              {selectedItem.checked ? null : <Icon name="check" size={18} />}
              {selectedItem.checked ? "Uncheck" : "Check off"}
            </button>
            {panelOffline ? (
              <p role="status" data-state="offline" className="rounded-2xl bg-table-header px-4 py-3 text-left text-body text-ink dark:bg-white/10">
                You are offline.
              </p>
            ) : null}
          </div>
        ) : null;
        const panel = (panelWide: boolean) => (
          <OverlayPanel
            wide={panelWide}
            depth={sheet && editingId ? 1 : 0}
            title={sheet && editingId ? "Edit item" : selectedItem?.name || "Item"}
            onClose={closeOverlay}
            onBack={sheet && editingId && selectedId ? closeForm : undefined}
            form={Boolean(sheet && editingId)}
            confirming={confirmDelete}
            slim={Boolean(sheet && editingId)}
            sheet={Boolean(sheet && editingId)}
            action={sheet && editingId ? (
              <button type="submit" form="grocery-form" disabled={offline || saving || panelOffline || conflict?.kind === "gone"} className="inline-flex h-11 min-w-11 items-center justify-center bg-transparent p-0 disabled:opacity-50">
                <span className="inline-flex h-8 items-center justify-center rounded-xl bg-brand px-3.5 text-body font-medium text-on-brand">{saving ? "Saving…" : "Save"}</span>
              </button>
            ) : (
              <button type="button" disabled={panelOffline} onClick={() => { if (selectedItem && !panelOffline) openEdit(selectedItem); }} className={`inline-flex h-11 items-center px-2 text-body font-medium ${panelOffline ? "text-muted opacity-50" : "text-accent"}`}>
                Edit
              </button>
            )}
          >
            {overlayBody}
          </OverlayPanel>
        );
        return (
          <>
            {sheet && (!overlayOn || !editingId) ? (
              <Sheet
                title={editingId ? "Edit item" : "Add an item"}
                onClose={cancel}
                frame
                dock={wide ? "panel" : "sheet"}
                titleClassName="text-section font-medium"
                header="slim"
                formId="grocery-form"
                saveLabel={saving ? "Saving…" : "Save"}
                saveDisabled={saveDisabled || panelOffline}
                aside={
                  wide && editingId && !overlayOn ? (
                    <button type="button" className="inline-flex min-h-11 min-w-11 items-center justify-center px-2 text-body font-medium text-warn disabled:opacity-50" onClick={() => setConfirmDelete(true)} disabled={offline || saving}>
                      Delete
                    </button>
                  ) : null
                }
              >
                {itemForm}
              </Sheet>
            ) : null}
            {panelOpen && wide ? panel(true) : null}
            {panelOpen && !wide ? panel(false) : null}
          </>
        );
      })()}
      {confirmClear ? (
        <div className="scrim scrim-enter fixed inset-0 z-50 flex items-end justify-center p-4 pb-[calc(var(--primary-nav-height,84px)+16px)] sm:items-center sm:pb-4">
          <div role="alertdialog" aria-modal="true" aria-labelledby="grocery-clear-title" id="grocery-clear-dialog" className="dialog-enter w-full max-w-[360px] rounded-[20px] bg-surface p-5 shadow-overlay">
            <h2 id="grocery-clear-title" className="text-section font-medium">Remove {checkedCount} checked {checkedCount === 1 ? "item" : "items"}?</h2>
            <p className="mt-2 text-body text-muted">{checkedNames}. This can't be undone.</p>
            {formError ? <p role="alert" className="mt-3 text-meta font-medium text-[var(--warn)]">{formError}</p> : null}
            <button type="button" className="mt-5 flex min-h-12 w-full items-center justify-center rounded-xl bg-warn px-4 text-body font-medium text-on-warn disabled:opacity-50" onClick={() => void clearChecked()} disabled={offline || saving}>
              Remove checked
            </button>
            <button type="button" className="mt-2 flex min-h-12 w-full items-center justify-center rounded-xl border border-[#C9CEC8] bg-surface px-4 text-body font-medium" onClick={() => { setConfirmClear(false); setFormError(""); }}>
              Cancel
            </button>
          </div>
        </div>
      ) : null}
      {overlayOn && confirmDelete ? <ConfirmDialog title="Delete this item?" onCancel={() => { setConfirmDelete(false); setFormError(""); }} onConfirm={() => void removeItem()} /> : null}
      {!overlayOn && confirmDelete ? (
        <div className="scrim scrim-enter fixed inset-0 z-50 flex items-end justify-center p-4 pb-[calc(var(--primary-nav-height,84px)+16px)] sm:items-center sm:pb-4">
          <div role="alertdialog" aria-modal="true" aria-labelledby="grocery-delete-title" id="grocery-delete-dialog" className="dialog-enter w-full max-w-[360px] rounded-[20px] bg-surface p-5 shadow-overlay">
            <h2 id="grocery-delete-title" className="text-section font-medium">Delete this item?</h2>
            <p className="mt-2 break-words text-body">{draft.name.trim()}</p>
            <p className="mt-2 text-body text-muted">This can't be undone.</p>
            {formError ? <p role="alert" className="mt-3 text-meta font-medium text-[var(--warn)]">{formError}</p> : null}
            <button type="button" className="mt-5 flex min-h-12 w-full items-center justify-center rounded-xl bg-warn px-4 text-body font-medium text-on-warn disabled:opacity-50" onClick={() => void removeItem()} disabled={offline || saving}>
              Delete
            </button>
            <button type="button" className="mt-2 flex min-h-12 w-full items-center justify-center rounded-xl border border-[#C9CEC8] bg-surface px-4 text-body font-medium" onClick={() => { setConfirmDelete(false); setFormError(""); }}>
              Cancel
            </button>
          </div>
        </div>
      ) : null}
      <UndoNote swipe={swipe} noun="Item" wide={wide} />
    </div>
  );
}
