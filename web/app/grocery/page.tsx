"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Icon } from "../../components/Icon";
import { SettingsLink } from "../../components/SettingsLink";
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
import { existingName, groupGrocery, sectionSuggestions } from "../../lib/grocery.mjs";
import { Wordmark } from "../../components/Brand";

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

function metaLine(item: GroceryItem) {
  const quantity = item.quantity?.trim() || "";
  const section = item.section?.trim() || "";
  if (quantity && section) return `${quantity} · ${section}`;
  return quantity || section;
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

  const groups = useMemo(() => groupGrocery(items) as { label: string; items: GroceryItem[] }[], [items]);
  const sections = useMemo(() => sectionSuggestions(items) as string[], [items]);
  const hint = existingName(items, draft.name, editingId || "");
  const checkedItems = items
    .filter((item) => item.checked)
    .slice()
    .sort((left, right) => (left.checkedAt || left.updatedAt) - (right.checkedAt || right.updatedAt) || left.createdAt - right.createdAt || (left.id < right.id ? -1 : 1));
  const checkedCount = checkedItems.length;
  const checkedNames =
    checkedItems.length <= 1
      ? checkedItems.map((item) => item.name).join("")
      : checkedItems.length === 2
        ? `${checkedItems[0].name} and ${checkedItems[1].name}`
        : `${checkedItems
            .slice(0, -1)
            .map((item) => item.name)
            .join(", ")}, and ${checkedItems[checkedItems.length - 1].name}`;
  const addDisabled = offline || mode !== "ready";
  const saveDisabled = offline || saving || (Boolean(editingId) && conflict?.kind === "gone");
  const selectedItem = items.find((item) => item.id === selectedId) || null;
  const panelOffline = overlayOn && (overlayHold === "offline" || offline);
  const panelOpen = overlayOn && (Boolean(selectedItem) || (sheet && Boolean(editingId)));

  const banners = (
    <>
      {link === "offline" && savedAt ? (
        <p role="status" data-offline="true" data-link="offline" className="pointer-events-none mx-4 mt-3 rounded-2xl border border-line bg-surface px-3.5 py-3 text-body font-medium text-ink">
          Offline
          <span className="mt-0.5 block text-meta font-normal text-muted">Last updated {formatDetroit(savedAt)}</span>
          <span className="block text-meta font-normal text-muted">America/Detroit</span>
        </p>
      ) : null}
      {link === "reconnecting" ? (
        <p role="status" data-offline="true" data-link="reconnecting" className="pointer-events-none mx-4 mt-3 rounded-2xl border border-[color-mix(in_srgb,var(--warn)_35%,transparent)] bg-[color-mix(in_srgb,var(--warn)_14%,var(--surface))] px-3.5 py-3 text-body font-medium text-ink">
          Reconnecting…
        </p>
      ) : null}
      {link === "back" ? (
        <p role="status" data-link="back" className="pointer-events-none mx-4 mt-3 flex items-center justify-between gap-3 rounded-2xl border border-line bg-surface px-3.5 py-3 text-body font-medium text-ink">
          <span>Back online</span>
          <button type="button" className="pointer-events-auto min-h-11 px-2 text-meta font-medium text-muted" onClick={() => setLink("live")}>
            Dismiss
          </button>
        </p>
      ) : null}
    </>
  );

  return (
    <div data-ready={mode === "loading" || (skeletonOn && phase === "skeleton" && hold !== "skel") ? undefined : "true"} data-layout={wide ? "panel" : "sheet"} className={`grocery-type ${wide ? "flex min-w-0 items-start gap-6 px-8 pt-4" : "min-w-0"}`}>
      <div className={`relative min-w-0 flex-1 ${wide ? (sheet ? "max-w-[520px] opacity-50" : "max-w-[640px]") : ""}`}>
        <header className={`relative flex items-start justify-between gap-3 ${wide ? "" : "px-5 pt-2"}`}>
          {skeletonOn && (reloading || refreshing) ? <RefreshBar /> : null}
          <div>
            <p className="text-meta text-muted"><Wordmark /></p>
            <h1 className="text-title font-medium">Grocery</h1>
          </div>
          <SettingsLink />
        </header>
        <div className="pointer-events-none absolute inset-x-0 top-0 z-20">{banners}</div>
        {checkedCount > 0 ? (
          <div data-checked-bar="true" className="relative z-30 mx-4 mt-3 flex items-center justify-between gap-3 rounded-2xl border border-line bg-surface px-3.5 py-2.5 text-ink">
            <p className="text-body text-ink">{checkedCount} checked</p>
            <button
              type="button"
              className="flex min-h-11 items-center justify-center rounded-xl bg-ink px-4 text-body font-medium text-page disabled:opacity-50"
              aria-disabled={offline || undefined}
              onClick={() => {
                if (offline) {
                  setCheckNotice(true);
                  return;
                }
                setFormError("");
                setConfirmClear(true);
              }}
            >
              Remove checked
            </button>
          </div>
        ) : null}
        {checkNotice ? (
          <p role="status" data-check-notice="true" className="relative z-30 mx-4 mt-3 rounded-2xl border border-line bg-surface px-3.5 py-3 text-body">
            Can't check off offline
          </p>
        ) : null}
        {listError ? (
          <p role="alert" className="mx-4 mt-3 text-meta font-medium text-warn">
            {listError}
          </p>
        ) : null}
        {bones ? <GrocerySkeleton /> : null}
        {showError ? <LoadError onRetry={() => { setMode("loading"); restart(); void load(); }} /> : null}
        {showEmptyHold ? <p className="px-5 py-16 text-center text-body" data-state="empty">No items.</p> : null}
        {!blocked && mode === "ready" && items.length === 0 ? (
          <div className="reveal mt-16 flex flex-col items-center px-5 text-center" data-empty="true">
            <span className="grid h-16 w-16 place-items-center rounded-full bg-[var(--table-header)] text-ink" data-empty-icon="true">
              <Icon name="check-square" size={28} />
            </span>
            <p className="mt-4 text-section font-medium">No items</p>
            <button
              type="button"
              className="mt-6 flex min-h-12 w-full items-center justify-center rounded-xl bg-brand px-4 text-body font-medium text-on-brand disabled:opacity-50"
              onClick={openAdd}
              disabled={addDisabled}
            >
              Add an item
            </button>
          </div>
        ) : null}
        {!blocked && mode === "ready" && items.length > 0 ? (
          <div className="reveal" data-reveal="grocery">
            {groups.map((group) => (
              <section key={group.label} aria-label={group.label}>
                <h2 className="mt-4 flex items-baseline justify-between px-5 text-section font-medium">
                  <span>{group.label}</span>
                  <span className="text-meta font-normal text-muted">{group.items.length}</span>
                </h2>
                <ul className="mt-2 space-y-2 px-4">
                  {group.items.map((item: GroceryItem) => {
                    const meta = metaLine(item);
                    return (
                      <SwipeRow key={item.id} disabled={offline || mode !== "ready"} onDelete={() => {
                          if (selectedId === item.id) setSelectedId("");
                          swipe.begin(item.id);
                        }} aria-current={overlayOn && wide && item.id === selectedId ? "true" : undefined} data-selected={overlayOn && wide && item.id === selectedId ? "true" : undefined} className={`card flex min-w-0 items-center ${overlayOn && wide && item.id === selectedId ? "row-selected" : ""}`}>
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={item.checked ? "true" : "false"}
                          aria-label={item.checked ? `Uncheck ${item.name}` : `Check ${item.name}`}
                          className="grid h-11 w-11 shrink-0 place-items-center"
                          onClick={() => void toggle(item)}
                        >
                          {item.checked ? (
                            <span className="grid h-6 w-6 place-items-center rounded-full bg-ink text-page" aria-hidden="true">
                              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3">
                                <path d="M5 12.5 10 17.5 19 7.5" />
                              </svg>
                            </span>
                          ) : (
                            <span className="h-6 w-6 rounded-full border border-subtle-border" aria-hidden="true" />
                          )}
                        </button>
                        <button
                          type="button"
                          data-item-id={item.id}
                          className="min-h-11 min-w-0 flex-1 py-3.5 pr-3.5 text-left disabled:opacity-60"
                          aria-label={`Edit ${item.name}`}
                          disabled={offline}
                          onClick={() => (overlayOn ? openItem(item) : openEdit(item))}
                        >
                          <p className={`break-words text-body font-medium ${item.checked ? "text-muted line-through" : ""}`}>{item.name}</p>
                          {meta ? <p className="mt-1 break-words text-meta text-muted">{meta}</p> : null}
                          {item.notes ? <p className="mt-1 break-words text-meta text-muted">{item.notes}</p> : null}
                        </button>
                      </SwipeRow>
                    );
                  })}
                </ul>
              </section>
            ))}
            {wide ? (
              <button
                type="button"
                className="ml-4 mt-4 flex min-h-12 max-w-[200px] items-center justify-center rounded-xl bg-brand px-4 text-body font-medium text-on-brand disabled:opacity-50"
                onClick={openAdd}
                disabled={addDisabled}
              >
                Add an item
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      {wide && !sheet && !panelOpen ? (
        <aside className="card h-fit w-[400px] shrink-0 p-5">
          <h2 className="text-section font-medium">Select an item</h2>
        </aside>
      ) : null}
      {!wide && items.length > 0 ? (
        <button
          type="button"
          aria-label="Add an item"
          className="reveal fixed bottom-[100px] right-5 z-20 grid h-14 w-14 place-items-center rounded-full bg-brand text-on-brand shadow-floating disabled:opacity-50"
          onClick={openAdd}
          disabled={addDisabled}
        >
          <Icon name="plus" size={24} strokeWidth={2.2} />
        </button>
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
                    {sections.map((section) => (
                      <option key={section} value={section}>
                        {section}
                      </option>
                    ))}
                    {draft.section && !sections.includes(draft.section) ? <option value={draft.section}>{draft.section}</option> : null}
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
