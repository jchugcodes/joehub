"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Icon } from "../../components/Icon";
import { AreaHead, HeadButton } from "../../components/AreaHead";
import { Notice } from "../../components/Notice";
import { Ticks } from "../../components/Ticks";
import { useOverlayHolds, useOverlays, useSkeletonHolds, useSkeletons } from "../../components/LivePages";
import { ConfirmDialog, OverlayPanel } from "../../components/OverlayPanel";
import { changedFields, resolveEdit } from "../../lib/live-conflict.mjs";
import { EditConflictNotice } from "../../components/EditConflictNotice";
import { Sheet } from "../../components/Sheet";
import { DeleteRow, FactRow, FieldGroup, FieldRow, NotesField, BARE_FIELD, ROW_LABEL, ROW_WELL, WELL_FIELD } from "../../components/FieldGroup";
import { LoadError, RefreshBar, TasksSkeleton, TextLine } from "../../components/Skeleton";
import { useSkeletonPhase } from "../../components/SkeletonHold";
import { readOverlayHold } from "../../lib/overlay-motion.mjs";
import { readSkeletonHold } from "../../lib/skeleton-gate.mjs";
import { ManageLists, Swatch, TaskListMenu, listAccent, type TaskList } from "../../components/TaskLists";
import { detroitCalendarDate } from "../../lib/detroit-date.mjs";
import { nextPaletteColor, resolveTaskList } from "../../lib/list-display.mjs";
import { byCreated, dueGroups, dueText, isLate, lateFirst } from "../../lib/tasks-view.mjs";
import { SwipeRow, UndoNote } from "../../components/SwipeRow";
import { useSwipeDelete } from "../../lib/use-swipe-delete";
import { tabMemory, useTabRecall, useTabRemember } from "../../lib/use-tab-memory";

const CACHE_KEY = "joehub.tasks.unfinished";
// XL: the list kept in memory between tab switches (lib/tab-memory.mjs), alongside the offline copy above.
const MEMORY_KEY = "tasks";

type TasksMemory = { tasks: Task[]; lists: TaskList[]; savedAt: number | null };

type Priority = "High" | "Medium" | "Low";
type Status = "To do" | "Doing" | "Blocked" | "Done";

interface Task {
  id: string;
  title: string;
  notes?: string;
  dueDate?: string;
  priority?: Priority;
  status: Status | "Done";
  project?: string;
  createdAt: number;
  updatedAt: number;
  completedAt?: number;
  bot?: { name: string; detail: string; progress?: number };
}

interface Draft {
  title: string;
  notes: string;
  dueDate: string;
  priority: "" | Priority;
  status: Status;
  project: string;
}

/** A bot at work on this task: the Tangerine wash, what it is doing, and its progress as ticks. */
function BotLine({ bot }: { bot: NonNullable<Task["bot"]> }) {
  const progress = typeof bot.progress === "number" ? Math.max(0, Math.min(100, bot.progress)) : null;
  const saysPercent = progress != null && bot.detail.includes(`${progress}%`);
  return (
    <div className="rounded-card px-4 py-3 font-outfit text-ink" style={{ background: "color-mix(in srgb, var(--brand) 12%, var(--surface))" }} data-bot={bot.name}>
      <div className="flex items-start gap-3">
        <Icon name="bot" size={20} className="mt-px shrink-0" />
        <p className="min-w-0 flex-1 text-meta leading-[20px]">
          <span className="font-semibold">{bot.name}</span>
          <span className="text-muted-strong"> {bot.detail}</span>
        </p>
        {progress != null && !saysPercent ? <span className="shrink-0 font-semibold tabular-nums">{progress}%</span> : null}
      </div>
      {progress != null ? (
        <div className="mt-2">
          <Ticks count={30} height={18} label={`${bot.name} is ${progress}% done`} parts={[{ value: progress, color: "var(--brand)" }, { value: 100 - progress, color: "color-mix(in srgb, var(--ink) 18%, transparent)" }]} />
        </div>
      ) : null}
    </div>
  );
}

const emptyDraft = (): Draft => ({
  title: "",
  notes: "",
  dueDate: "",
  priority: "",
  status: "To do",
  project: "",
});

function draftFrom(task: Task): Draft {
  return {
    title: task.title,
    notes: task.notes || "",
    dueDate: task.dueDate || "",
    priority: task.priority || "",
    status: task.status === "Doing" || task.status === "Blocked" ? task.status : "To do",
    project: task.project || "",
  };
}

type EditConflict = { kind: "changed"; latest: Draft; updatedAt: number } | { kind: "gone" };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const STATUS_VAR: Record<string, string> = {
  "To do": "var(--status-todo)",
  Doing: "var(--status-doing)",
  Blocked: "var(--status-blocked)",
  Done: "var(--status-done)",
};

function detroitToday(now = Date.now()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Detroit", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

function dueLabel(iso: string, today = detroitToday()) {
  if (!iso) return "";
  if (iso === today) return "Due Today";
  const month = Number(iso.slice(5, 7));
  const day = Number(iso.slice(8, 10));
  if (!month || !day) return `Due ${iso}`;
  return `Due ${MONTHS[month - 1]} ${day}`;
}

function createdLabel(ms: number) {
  if (!Number.isFinite(ms)) return "";
  const ymd = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Detroit", year: "numeric", month: "2-digit", day: "2-digit" }).format(ms);
  const month = Number(ymd.slice(5, 7));
  const day = Number(ymd.slice(8, 10));
  if (!month || !day) return "";
  return `Created ${MONTHS[month - 1]} ${day}`;
}

function completedLabel(ms: number) {
  const ymd = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Detroit", year: "numeric", month: "2-digit", day: "2-digit" }).format(ms);
  const month = Number(ymd.slice(5, 7));
  const day = Number(ymd.slice(8, 10));
  if (!month || !day) return "Completed";
  return `Completed ${MONTHS[month - 1]} ${day}`;
}

function taskMeta(task: Task, lists: TaskList[] = [], today = detroitToday()) {
  const list = task.project ? resolveTaskList(task.project, lists).label : "";
  return [list, task.priority, task.dueDate ? dueLabel(task.dueDate, today) : ""].filter(Boolean).join(" · ");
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

function readCache(): { savedAt: number; tasks: Task[] } | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { savedAt?: unknown; tasks?: unknown };
    if (!parsed || typeof parsed.savedAt !== "number" || !Array.isArray(parsed.tasks)) return null;
    return { savedAt: parsed.savedAt, tasks: parsed.tasks as Task[] };
  } catch {
    return null;
  }
}

function writeCache(tasks: Task[], savedAt: number) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ savedAt, tasks }));
  } catch {
    // A full or blocked cache still leaves the on-screen list usable.
  }
  // Every write here is the whole unfinished list, so the in-memory copy follows it, even mid-search or after leaving.
  tabMemory.revise(MEMORY_KEY, (kept: TasksMemory) => ({ ...kept, tasks, savedAt }));
}

function newKey() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `key-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export default function TasksPage() {
  const search = useSearchParams();
  const asOf = search.get("asOf") || "";
  const skeletonOn = useSkeletons();
  const holdsOn = useSkeletonHolds();
  const hold = readSkeletonHold(search, holdsOn);
  const overlayOn = useOverlays();
  const overlayHold = readOverlayHold(search, useOverlayHolds());
  const recalled = useTabRecall<TasksMemory>(MEMORY_KEY);
  const [mode, setMode] = useState<"loading" | "ready" | "error">(recalled ? "ready" : "loading");
  const [allTasks, setTasks] = useState<Task[]>(() => recalled?.tasks ?? []);
  const [savedAt, setSavedAt] = useState<number | null>(recalled?.savedAt ?? null);
  const [offline, setOffline] = useState(false);
  const [link, setLink] = useState<"live" | "offline" | "reconnecting" | "back">("live");
  const downRef = useRef(false);
  const [sheet, setSheet] = useState<null | "add" | "edit">(null);
  const [editingId, setEditingId] = useState("");
  const [gone, setGone] = useState("");
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [titleError, setTitleError] = useState("");
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);
  const [query, setQuery] = useState("");
  const [activeQuery, setActiveQuery] = useState("");
  // False while the list on screen holds a search's matches rather than every task.
  const [whole, setWhole] = useState(true);
  const [wide, setWide] = useState(false);
  const [group, setGroup] = useState<"all" | "status" | "project">("all");
  const [sortOrder, setSortOrder] = useState<"newest" | "oldest">("newest");
  const [sortOpen, setSortOpen] = useState(false);
  const [lists, setLists] = useState<TaskList[]>(() => recalled?.lists ?? []);
  const [listOpen, setListOpen] = useState(false);
  const [newListName, setNewListName] = useState("");
  const [newListColor, setNewListColor] = useState("");
  const [colorOpen, setColorOpen] = useState(false);
  const [listError, setListError] = useState("");
  const [manage, setManage] = useState<null | "home" | "edit" | "delete">(null);
  const [editList, setEditList] = useState<TaskList | null>(null);
  const [editName, setEditName] = useState("");
  const [editColor, setEditColor] = useState<string | null>(null);
  const [manageError, setManageError] = useState("");
  const [manageSaving, setManageSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [selectedId, setSelectedId] = useState("");
  // TG2: finishing a task says Done with Undo for a few seconds; Undo reopens it.
  const [doneNote, setDoneNote] = useState<Task | null>(null);
  const savingRef = useRef(false);
  const actingRef = useRef(false);
  const idemRef = useRef("");
  const loadGen = useRef(0);
  // TJ: a swipe-deleted task is hidden at once and its DELETE waits for the Undo window. Every list below reads `tasks`, which never includes it.
  const swipe = useSwipeDelete({
    failMessage: "Couldn't delete this task. It is still here.",
    send: async (id) => {
      // Discard any read already in flight, so it can't bring the task back.
      loadGen.current += 1;
      try {
        const response = await fetch(`/api/tasks/${id}`, { method: "DELETE", keepalive: true });
        return response.ok || response.status === 404;
      } catch {
        return false;
      }
    },
    onDeleted: (id) => {
      setTasks((current) => current.filter((task) => task.id !== id));
      tabMemory.revise(MEMORY_KEY, (kept: TasksMemory) => ({ ...kept, tasks: kept.tasks.filter((task) => task.id !== id) }));
      const snap = readCache();
      if (snap) writeCache(snap.tasks.filter((task) => task.id !== id), Date.now());
    },
  });
  const tasks = useMemo(() => (swipe.hidden.length ? allTasks.filter((task) => !swipe.hidden.includes(task.id)) : allTasks), [allTasks, swipe.hidden]);
  const kept = useMemo<TasksMemory>(() => ({ tasks, lists, savedAt }), [tasks, lists, savedAt]);
  // A search shows only its matches, so only the full list is kept.
  useTabRemember(MEMORY_KEY, kept, mode === "ready" && whole && !activeQuery);
  const [conflict, setConflict] = useState<EditConflict | null>(null);
  const editRef = useRef({ open: false, id: "", draft: emptyDraft(), base: emptyDraft(), baseAt: 0 });
  const queryRef = useRef("");
  const seenRef = useRef(false);
  const skeletonRef = useRef(false);
  skeletonRef.current = skeletonOn;
  const [reloading, setReloading] = useState(false);
  const { phase, refreshing, restart } = useSkeletonPhase(skeletonOn, hold, mode === "loading", mode === "ready" && tasks.length > 0, mode === "error");
  const bones = skeletonOn && (hold === "skel" || phase === "skeleton");
  // A failed load ends the skeleton first (after its minimum), so the error replaces it in place.
  const showError = skeletonOn && (hold === "error" || (mode === "error" && hold !== "empty" && hold !== "skel" && phase !== "skeleton"));
  const showEmptyHold = skeletonOn && hold === "empty";
  const blocked = bones || showError || showEmptyHold;

  const showCached = useCallback((snap: { savedAt: number; tasks: Task[] } | null) => {
    queryRef.current = "";
    setQuery("");
    setActiveQuery("");
    if (snap) {
      setTasks(snap.tasks);
      setWhole(true);
      setSavedAt(snap.savedAt);
      setMode("ready");
    }
    downRef.current = true;
    setOffline(true);
    setLink("offline");
  }, []);

  // GF: a fresh list arrived while an edit is open. Never touch the draft unless there is nothing unsaved.
  const reconcileEdit = useCallback((fresh: Task[]) => {
    const edit = editRef.current;
    if (!edit.open || !edit.id) return;
    const server = fresh.find((task) => task.id === edit.id) || null;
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

  const load = useCallback(async () => {
    const gen = ++loadGen.current;
    const q = queryRef.current.trim();
    const showBar = seenRef.current && skeletonRef.current;
    if (showBar) setReloading(true);
    try {
      const params = new URLSearchParams();
      if (q) params.set("q", q);
      if (asOf) params.set("asOf", asOf);
      const response = await fetch(params.size ? `/api/tasks?${params}` : "/api/tasks", { cache: "no-store" });
      if (!response.ok) throw new Error(String(response.status));
      const body = (await response.json()) as unknown;
      if (!Array.isArray(body)) throw new Error("tasks");
      if (gen !== loadGen.current) return;
      const next = body as Task[];
      const at = Date.now();
      if (!q) writeCache(next, at);
      setTasks(next);
      setWhole(!q);
      if (!q) {
        setSavedAt(at);
        reconcileEdit(next);
      }
      try {
        const listsResponse = await fetch("/api/lists", { cache: "no-store" });
        if (listsResponse.ok && gen === loadGen.current) {
          const listed = (await listsResponse.json()) as unknown;
          if (Array.isArray(listed)) setLists(listed as TaskList[]);
        }
      } catch {
        // The task list still stands when lists cannot be read.
      }
      setActiveQuery(q);
      const recovered = downRef.current;
      downRef.current = false;
      setOffline(false);
      setLink(recovered ? "back" : "live");
      setMode("ready");
      seenRef.current = true;
    } catch {
      if (gen !== loadGen.current) return;
      const snap = readCache();
      showCached(snap);
      // A list already on screen (kept from an earlier visit, say) stays up; only a first load that fails shows the error.
      if (!snap) setMode((current) => (current === "ready" ? current : "error"));
    } finally {
      if (showBar) setReloading(false);
    }
  }, [asOf, showCached, reconcileEdit]);

  useEffect(() => {
    void load();
    const onFocus = () => void load();
    const onOffline = () => {
      showCached(readCache());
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

  editRef.current.open = sheet === "edit";
  editRef.current.id = editingId;
  editRef.current.draft = draft;
  useEffect(() => {
    if (sheet !== "edit") setConflict(null);
  }, [sheet]);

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
    if (link !== "back") return undefined;
    const timer = window.setTimeout(() => setLink("live"), 3000);
    return () => window.clearTimeout(timer);
  }, [link]);

  useEffect(() => {
    if (!confirmDelete) return undefined;
    const onKey = (event: KeyboardEvent) => {
      event.stopPropagation();
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setConfirmDelete(false);
        return;
      }
      if (event.key !== "Tab") return;
      const root = document.getElementById("delete-dialog");
      const nodes = root ? [...root.querySelectorAll<HTMLElement>("button")] : [];
      if (nodes.length < 2) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [confirmDelete]);

  function openAdd() {
    if (offline || mode !== "ready") return;
    idemRef.current = newKey();
    setEditingId("");
    setDraft(emptyDraft());
    setTitleError("");
    setFormError("");
    setGone("");
    setSheet("add");
  }

  function openTask(task: Task) {
    if (offline || mode !== "ready") return;
    setSelectedId(task.id);
    setSheet(null);
    setConfirmDelete(false);
    setTitleError("");
    setFormError("");
  }

  function closeForm() {
    setSheet(null);
    setTitleError("");
    setFormError("");
    setConfirmDelete(false);
    setListOpen(false);
  }

  function closeOverlay() {
    setSelectedId("");
    setSheet(null);
    setEditingId("");
    setConfirmDelete(false);
    setTitleError("");
    setFormError("");
    setListOpen(false);
    setDraft(emptyDraft());
  }

  function openEdit(task: Task) {
    if (offline || mode !== "ready" || overlayHold === "offline") return;
    const opened = draftFrom(task);
    setEditingId(task.id);
    setDraft(opened);
    editRef.current.base = opened;
    editRef.current.baseAt = task.updatedAt;
    setConflict(null);
    setTitleError("");
    setFormError("");
    setGone("");
    if (overlayOn) {
      setSelectedId(task.id);
      window.setTimeout(() => setSheet("edit"), 0);
      return;
    }
    setSheet("edit");
  }

  async function removeTask() {
    if (!editingId || offline || savingRef.current) return;
    // Hold the poll off and discard any read already in flight, so it can't bring the task back.
    savingRef.current = true;
    loadGen.current += 1;
    try {
      const response = await fetch(`/api/tasks/${editingId}`, { method: "DELETE" });
      if (!response.ok) {
        setFormError("Couldn't delete this task. It is still here.");
        setConfirmDelete(false);
        return;
      }
      const removed = editingId;
      setTasks((current) => current.filter((task) => task.id !== removed));
      const snap = readCache();
      if (snap) writeCache(snap.tasks.filter((task) => task.id !== removed), Date.now());
      setConfirmDelete(false);
      setSheet(null);
      setEditingId("");
      setSelectedId("");
      if (!queryRef.current.trim()) void load();
    } catch {
      setFormError("Couldn't delete this task. It is still here.");
      setConfirmDelete(false);
    } finally {
      savingRef.current = false;
    }
  }

  function cancel() {
    if (savingRef.current) return;
    setSheet(null);
    setEditingId("");
    setTitleError("");
    setFormError("");
    setDraft(emptyDraft());
    setListOpen(false);
  }

  function openListMenu() {
    setNewListColor((current) => current || nextPaletteColor(lists));
    setListError("");
    setColorOpen(false);
    setListOpen(true);
    setManage(null);
  }

  async function addList() {
    const name = newListName.trim();
    if (!name) {
      setListError("Enter a list name.");
      return;
    }
    const response = await fetch("/api/lists", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, color: newListColor || nextPaletteColor(lists) }),
    });
    const body = (await response.json().catch(() => null)) as { id?: string; detail?: string; name?: string; color?: string | null; createdAt?: number; updatedAt?: number } | null;
    if (!response.ok || !body || typeof body.id !== "string") {
      setListError(body?.detail || "Couldn't add that list.");
      return;
    }
    const created: TaskList = { id: body.id, name: body.name || name, color: body.color || newListColor, createdAt: body.createdAt || Date.now(), updatedAt: body.updatedAt || Date.now(), count: 0 };
    setLists((current) => [...current, created]);
    setDraft((current) => ({ ...current, project: created.id }));
    setNewListName("");
    setListOpen(false);
    setColorOpen(false);
  }

  async function saveListEdit() {
    if (!editList || manageSaving || offline || (overlayOn && overlayHold === "offline")) return;
    setManageSaving(true);
    setManageError("");
    try {
      const response = await fetch(`/api/lists/${editList.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: editName, color: editColor }),
      });
      const body = (await response.json().catch(() => null)) as { detail?: string } | null;
      if (!response.ok) {
        setManageError(body?.detail || "Couldn't save this list.");
        return;
      }
      setManage("home");
      void load();
    } catch {
      setManageError("Couldn't save this list.");
    } finally {
      setManageSaving(false);
    }
  }

  async function removeList() {
    if (!editList || manageSaving || offline || (overlayOn && overlayHold === "offline")) return;
    setManageSaving(true);
    setManageError("");
    try {
      const response = await fetch(`/api/lists/${editList.id}`, { method: "DELETE" });
      const body = (await response.json().catch(() => null)) as { detail?: string } | null;
      if (!response.ok) {
        setManageError(body?.detail || "Couldn't delete this list.");
        return;
      }
      if (draft.project === editList.id) setDraft((current) => ({ ...current, project: "" }));
      setManage("home");
      setEditList(null);
      void load();
    } catch {
      setManageError("Couldn't delete this list.");
    } finally {
      setManageSaving(false);
    }
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (savingRef.current || offline) return;
    if (sheet === "edit" && conflict?.kind === "gone") return;
    const title = draft.title.trim();
    if (!title) {
      setTitleError("Enter a title.");
      setFormError("");
      document.getElementById("task-title")?.focus();
      return;
    }
    savingRef.current = true;
    loadGen.current += 1;
    setSaving(true);
    setTitleError("");
    setFormError("");
    const editing = sheet === "edit";
    const payload: Record<string, string | null> = editing
      ? {
          title,
          notes: draft.notes.trim() || null,
          dueDate: draft.dueDate || null,
          priority: draft.priority || null,
          status: draft.status,
          project: draft.project.trim() || null,
        }
      : { title, status: draft.status };
    if (editing) {
      // Send only what was changed, so a change made elsewhere to another field is not written over.
      const changed = new Set(changedFields(editRef.current.base, draft));
      const keep: Record<string, string> = { title: "title", notes: "notes", dueDate: "dueDate", priority: "priority", status: "status", project: "project" };
      if (changed.size) for (const key of Object.keys(keep)) if (!changed.has(key)) delete payload[key];
    }
    if (!editing) {
      if (draft.notes.trim()) payload.notes = draft.notes.trim();
      if (draft.dueDate) payload.dueDate = draft.dueDate;
      if (draft.priority) payload.priority = draft.priority;
      if (draft.project.trim()) payload.project = draft.project.trim();
    }
    try {
      const response = await fetch(editing ? `/api/tasks/${editingId}` : "/api/tasks", {
        method: editing ? "PATCH" : "POST",
        headers: editing
          ? { "content-type": "application/json" }
          : { "content-type": "application/json", "idempotency-key": idemRef.current },
        body: JSON.stringify(payload),
      });
      const body = (await response.json().catch(() => null)) as { detail?: string; field?: string; id?: string } | null;
      if (response.status === 404 && editing) {
        setSheet(null);
        setEditingId("");
        setSelectedId("");
        setDraft(emptyDraft());
        setGone(body?.detail || "This task is no longer here.");
        void load();
        return;
      }
      if (response.status === 400 && body?.field === "title") {
        setTitleError(body.detail || "Enter a title.");
        document.getElementById("task-title")?.focus();
        return;
      }
      if (!response.ok || !body || typeof body.id !== "string") {
        setFormError(editing ? "Couldn't save these edits. Your changes are still here." : "Couldn't save this task. Your draft is still here.");
        return;
      }
      const task = body as Task;
      const at = Date.now();
      const next = editing
        ? tasks.map((item) => (item.id === task.id ? task : item)).filter((item) => item.status !== "Done")
        : [task, ...tasks.filter((item) => item.id !== task.id)];
      writeCache(next, at);
      setTasks(next);
      setSavedAt(at);
      setSheet(null);
      setEditingId("");
      setSelectedId("");
      setDraft(emptyDraft());
      void load();
    } catch {
      setFormError(editing ? "Couldn't save these edits. Your changes are still here." : "Couldn't save this task. Your draft is still here.");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  function rememberUnfinished(next: Task[], at: number) {
    const open = next.filter((item) => item.status !== "Done");
    writeCache(open, at);
    setSavedAt(at);
  }

  async function completeTask(task: Task) {
    if (offline || overlayHold === "offline" || actingRef.current) return;
    actingRef.current = true;
    loadGen.current += 1;
    try {
      const response = await fetch(`/api/tasks/${task.id}/complete`, { method: "POST" });
      const body = (await response.json().catch(() => null)) as Task | { detail?: string } | null;
      if (response.status === 404) {
        setGone(body && "detail" in body && body.detail ? body.detail : "This task is no longer here.");
        void load();
        return;
      }
      if (!response.ok || !body || !("id" in body)) return;
      const nextTask = body as Task;
      const at = Date.now();
      const snap = readCache();
      if (snap) writeCache(snap.tasks.map((item) => (item.id === nextTask.id ? nextTask : item)), at);
      setTasks((current) => current.map((item) => (item.id === nextTask.id ? nextTask : item)));
      setSavedAt(at);
      setDoneNote(nextTask);
      if (!queryRef.current.trim()) void load();
    } catch {
      // The list stays as it was. Complete stays available once the network returns.
    } finally {
      actingRef.current = false;
    }
  }

  async function reopenTask(task: Task) {
    if (offline || overlayHold === "offline" || actingRef.current) return;
    actingRef.current = true;
    loadGen.current += 1;
    try {
      const response = await fetch(`/api/tasks/${task.id}/reopen`, { method: "POST" });
      const body = (await response.json().catch(() => null)) as Task | { detail?: string } | null;
      if (response.status === 404) {
        setGone(body && "detail" in body && body.detail ? body.detail : "This task is no longer here.");
        void load();
        return;
      }
      if (!response.ok || !body || !("id" in body)) return;
      const nextTask = body as Task;
      setDoneNote((current) => (current?.id === nextTask.id ? null : current));
      const snap = readCache();
      const without = (snap?.tasks || []).filter((item) => item.id !== nextTask.id);
      rememberUnfinished([nextTask, ...without], Date.now());
      if (queryRef.current.trim()) {
        setTasks((current) => current.map((item) => (item.id === nextTask.id ? nextTask : item)));
      }
      void load();
    } catch {
      // The search row stays until the network returns.
    } finally {
      actingRef.current = false;
    }
  }

  useEffect(() => {
    if (!doneNote) return undefined;
    const timer = window.setTimeout(() => setDoneNote(null), 6000);
    return () => window.clearTimeout(timer);
  }, [doneNote]);

  function submitSearch(event: React.FormEvent) {
    event.preventDefault();
    if (offline) return;
    queryRef.current = query;
    void load();
  }

  useEffect(() => {
    if (offline || mode === "loading") return undefined;
    const handle = window.setTimeout(() => {
      if (query.trim() === queryRef.current.trim()) return;
      queryRef.current = query;
      void load();
    }, 250);
    return () => window.clearTimeout(handle);
  }, [query, offline, mode, load]);

  function clearSearch() {
    if (offline) return;
    queryRef.current = "";
    setQuery("");
    setActiveQuery("");
    void load();
  }

  const addDisabled = offline || mode !== "ready";
  const controlsDisabled = offline || mode !== "ready";
  const openTasks = tasks.filter((task) => task.status !== "Done");
  const completedTasks = activeQuery ? [] : tasks.filter((task) => task.status === "Done");
  // A test's pinned time (asOf) also sets which tasks are late; otherwise it is today in Detroit.
  const asOfAt = asOf ? (/^\d{4}-\d{2}-\d{2}$/.test(asOf) ? Number.NaN : Date.parse(asOf)) : Number.NaN;
  const today = /^\d{4}-\d{2}-\d{2}$/.test(asOf) ? asOf : Number.isFinite(asOfAt) ? detroitToday(asOfAt) : detroitToday();
  const sections = useMemo(() => {
    const order = sortOrder;
    if (activeQuery) return [{ key: "all", label: "", items: lateFirst(tasks, today, order) as Task[] }];
    if (group === "all") return dueGroups(openTasks, today, order) as { key: string; label: string; items: Task[] }[];
    const ordered = lateFirst(openTasks, today, order) as Task[];
    const labelFor = (task: Task) => (group === "status" ? task.status : resolveTaskList(task.project, lists).label);
    const statusOrder = ["Doing", "To do", "Blocked"];
    const seen = [...new Set(ordered.map(labelFor))];
    const labels =
      group === "status"
        ? [...statusOrder.filter((status) => seen.includes(status as Task["status"])), ...seen.filter((status) => !statusOrder.includes(status))]
        : [...seen.filter((label) => label !== "No list").sort((a, b) => a.localeCompare(b)), ...seen.filter((label) => label === "No list")];
    return labels.map((label) => ({ key: label, label, items: ordered.filter((task) => labelFor(task) === label) }));
  }, [activeQuery, group, lists, openTasks, sortOrder, tasks, today]);
  const selectedTask = tasks.find((task) => task.id === selectedId) || null;
  const panelOffline = overlayOn && (overlayHold === "offline" || offline);
  const panelOpen = overlayOn && (Boolean(selectedTask) || (sheet === "edit" && Boolean(editingId)));
  const lateCount = openTasks.filter((task) => isLate(task, today)).length;
  function renderTask(task: Task) {
    const done = task.status === "Done";
    const late = isLate(task, today);
    const when = dueText(task, today);
    const list = task.project ? resolveTaskList(task.project, lists) : null;
    const statusColor = STATUS_VAR[task.status] || "var(--muted)";
    const listColor = listAccent(resolveTaskList(task.project, lists).color);
    const accent = activeQuery ? "" : group === "status" ? statusColor : group === "project" && listColor ? listColor : "";
    const selected = overlayOn && wide && task.id === selectedId;
    const bot = task.bot && !done ? task.bot : null;
    const progress = bot && typeof bot.progress === "number" ? Math.max(0, Math.min(100, bot.progress)) : null;
    // One line under the name: what state it is in, where it lives, when it is due (in warn when late), then the note.
    const parts: { text: string; warn?: boolean; when?: boolean }[] = done
      ? [{ text: typeof task.completedAt === "number" ? completedLabel(task.completedAt) : "Completed" }]
      : [
          ...(group !== "status" && task.status !== "To do" ? [{ text: task.status }] : []),
          ...(group !== "project" && list ? [{ text: list.label }] : []),
          // The Today group already says when.
          ...(when && !(group === "all" && !activeQuery && when === "Today") ? [{ text: when, warn: late, when: true }] : []),
          ...(task.notes ? [{ text: task.notes }] : []),
        ];
    const shadow = [accent ? `inset 3px 0 0 ${accent}` : "", selected ? "inset 0 0 0 1px var(--selected-row-line)" : ""].filter(Boolean).join(", ");
    return (
      <SwipeRow
        key={task.id}
        disabled={offline || mode !== "ready"}
        onDelete={() => {
          if (selectedId === task.id) setSelectedId("");
          setDoneNote(null);
          swipe.begin(task.id);
        }}
        aria-current={selected ? "true" : undefined}
        data-selected={selected ? "true" : undefined}
        className="flex min-w-0 items-start gap-3 px-4 before:pointer-events-none before:absolute before:inset-x-4 before:top-0 before:h-px before:bg-line first:before:hidden"
        style={{
          backgroundColor: selected ? "var(--selected-row)" : bot ? "color-mix(in srgb, var(--brand) 12%, var(--surface))" : "var(--surface)",
          ...(shadow ? { boxShadow: shadow } : {}),
        }}
      >
        <button
          type="button"
          data-complete={done ? undefined : "true"}
          data-reopen={done ? "true" : undefined}
          className="ds-focus -ml-2 mt-2 grid h-11 w-11 shrink-0 place-items-center rounded-pill disabled:opacity-50"
          aria-label={done ? `Reopen ${task.title}` : `Complete ${task.title}`}
          disabled={controlsDisabled}
          onClick={() => void (done ? reopenTask(task) : completeTask(task))}
        >
          <span className="ds-check" data-on={done ? "true" : "false"} aria-hidden="true">
            <Icon name="check" size={16} strokeWidth={3} />
          </span>
        </button>
        <button
          type="button"
          className="ds-focus min-h-row min-w-0 flex-1 py-2.5 text-left disabled:opacity-50"
          aria-label={`Edit ${task.title}`}
          disabled={offline}
          onClick={() => (overlayOn ? openTask(task) : openEdit(task))}
        >
          <span data-done={done ? "true" : undefined} className={`block font-medium leading-[22px] [overflow-wrap:anywhere] ${done ? "text-muted line-through" : ""}`}>
            {task.title}
          </span>
          {parts.length ? (
            <span className="block truncate text-meta leading-[18px] text-muted" data-task-sub="">
              {parts.map((part, at) => (
                <span key={at} data-when={part.when ? (part.warn ? "late" : "due") : undefined} className={part.warn ? "font-medium text-warn" : undefined}>
                  {at ? " · " : ""}
                  {part.text}
                </span>
              ))}
            </span>
          ) : null}
          {bot ? (
            <span className="mt-2 block pb-1" data-bot-row={bot.name}>
              <span className="flex items-center gap-1.5 text-meta leading-[18px]">
                <Icon name="bot" size={16} className="shrink-0" />
                <span className="font-semibold">{bot.name}</span>
                <span className="min-w-0 truncate text-muted-strong">{bot.detail}</span>
              </span>
              {progress != null ? (
                <span className="mt-2 block">
                  <Ticks count={30} height={16} label={`${bot.name} is ${progress}% done`} parts={[{ value: progress, color: "var(--brand)" }, { value: 100 - progress, color: "color-mix(in srgb, var(--ink) 18%, transparent)" }]} />
                </span>
              ) : null}
            </span>
          ) : null}
        </button>
        {task.priority === "High" && !done ? (
          <span className="mt-[21px] shrink-0 text-ink" title="High priority" data-priority="High">
            <Icon name="flag" size={18} />
            <span className="sr-only">High priority</span>
          </span>
        ) : null}
      </SwipeRow>
    );
  }
  const listCard = "overflow-hidden rounded-card bg-surface shadow-raised";

  return (
    <div data-ready={mode === "loading" || (skeletonOn && phase === "skeleton" && hold !== "skel") ? undefined : "true"} data-layout={wide ? "panel" : "sheet"} className={`tasks-type ${wide ? "flex min-w-0 items-start gap-6 pr-5" : "min-w-0"}`}>
      <div className={`relative min-w-0 flex-1 ${wide ? "max-w-[600px]" : ""}`}>
      <AreaHead title="Tasks" bar={skeletonOn && (reloading || refreshing) ? <RefreshBar /> : null}>
        <HeadButton icon="plus" label="Add a task" onClick={openAdd} disabled={addDisabled} />
      </AreaHead>
      {link === "offline" && savedAt ? (
        <p role="status" data-offline="true" data-link="offline" className="mx-5 mt-3 flex items-start gap-3 rounded-card bg-surface px-4 py-3 font-medium text-ink shadow-raised">
          <Icon name="offline" size={20} className="mt-0.5 shrink-0" />
          <span>
            Offline
            <span className="mt-0.5 block text-meta font-normal text-muted">Last updated {formatDetroit(savedAt)}</span>
            <span className="block text-meta font-normal text-muted">America/Detroit</span>
          </span>
        </p>
      ) : null}
      {link === "reconnecting" ? (
        <p role="status" data-offline="true" data-link="reconnecting" className="mx-5 mt-3 rounded-card bg-[color-mix(in_srgb,var(--warn)_14%,var(--surface))] px-4 py-3 font-medium text-ink">
          Reconnecting…
        </p>
      ) : null}
      {link === "back" ? (
        <p role="status" data-link="back" className="mx-5 mt-3 flex items-center justify-between gap-3 rounded-card bg-surface py-1 pl-4 pr-1 font-medium text-ink shadow-raised">
          <span>Back online</span>
          <button type="button" className="ds-focus min-h-11 rounded-pill px-3 text-meta font-medium text-muted" onClick={() => setLink("live")}>
            Dismiss
          </button>
        </p>
      ) : null}
      {gone ? (
        <p role="alert" data-missing="true" className="mx-5 mt-3 flex items-center gap-2 rounded-card bg-surface px-4 py-3 text-meta font-medium shadow-raised">
          <Icon name="alert" size={18} className="shrink-0 text-warn" />
          {gone}
        </p>
      ) : null}
      {mode === "ready" && !activeQuery && tasks.length === 0 ? null : (
      <div className="mt-2 space-y-2 px-5">
        <form onSubmit={submitSearch}>
          <label className="sr-only" htmlFor="task-search">
            Search tasks
          </label>
          <div className="flex min-h-tap items-center gap-2 rounded-ds-md bg-well px-3">
            <Icon name="search" size={18} className="shrink-0 text-muted-strong" />
            <input
              id="task-search"
              type="search"
              value={query}
              placeholder="Search tasks"
              disabled={controlsDisabled}
              onChange={(event) => setQuery(event.target.value)}
              className="min-w-0 flex-1 bg-transparent py-2.5 text-base outline-none placeholder:text-muted-strong disabled:opacity-50"
              autoComplete="off"
            />
            {query ? (
              <button type="button" className="ds-focus min-h-11 shrink-0 rounded-pill px-2 text-meta font-medium text-muted-strong disabled:opacity-50" onClick={clearSearch} disabled={controlsDisabled}>
                Clear
              </button>
            ) : null}
          </div>
        </form>
        {activeQuery ? null : (
        <div className="flex items-center gap-2">
          <div className="flex min-w-0 flex-1 gap-2" role="group" aria-label="Group tasks">
            {(
              [
                ["all", "All", "calendar"],
                ["status", "Status", "status"],
                ["project", "List", "list"],
              ] as const
            ).map(([value, label, icon]) => (
              <button key={value} type="button" aria-pressed={group === value} className="ds-chip ds-focus px-3" onClick={() => setGroup(value)}>
                <Icon name={icon} size={18} />
                {label}
              </button>
            ))}
          </div>
          <div className="relative shrink-0">
            <button
              type="button"
              className="ds-focus inline-flex min-h-11 items-center rounded-pill px-2 text-meta font-medium text-muted-strong"
              aria-expanded={sortOpen}
              aria-haspopup="menu"
              onClick={() => setSortOpen((open) => !open)}
            >
              {sortOrder === "newest" ? "Newest first" : "Oldest first"}
            </button>
            {sortOpen ? (
              <div role="menu" className="absolute right-0 top-11 z-10 min-w-40 rounded-ds-md bg-surface p-1 shadow-floating">
                {(["newest", "oldest"] as const).map((value) => (
                  <button
                    key={value}
                    type="button"
                    role="menuitemradio"
                    aria-checked={sortOrder === value}
                    className="ds-focus flex min-h-11 w-full items-center justify-between gap-3 rounded-ds-sm px-3 text-left"
                    onClick={() => {
                      setSortOrder(value);
                      setSortOpen(false);
                    }}
                  >
                    <span>{value === "newest" ? "Newest first" : "Oldest first"}</span>
                    {sortOrder === value ? <Icon name="check" size={18} /> : null}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        </div>
        )}
      </div>
      )}
      {activeQuery ? <p className="mt-3 px-5 text-meta text-muted">{tasks.length} {tasks.length === 1 ? "match" : "matches"}</p> : null}
      {bones ? <TasksSkeleton /> : null}
      {showError ? <LoadError onRetry={() => { setMode("loading"); restart(); void load(); }} /> : null}
      {showEmptyHold ? <p className="px-5 py-16 text-center text-body" data-state="empty">No tasks.</p> : null}
      {!blocked && mode === "loading" && !skeletonOn ? (
        <p className="mt-5 px-5 text-meta text-muted" role="status">
          Loading tasks…
        </p>
      ) : null}
      {!blocked && mode === "error" && !skeletonOn ? (
        <div className="reveal mt-3 px-5" data-state="error">
          <Notice tone="warn" icon="alert" title="Tasks unavailable" body="Tasks didn’t load. Your list is safe." action="Retry" onAction={() => void load()} />
        </div>
      ) : null}
      {!blocked && mode === "ready" && activeQuery && tasks.length === 0 ? (
        <div className="reveal mt-3 px-5" data-search-empty="true">
          <div className="rounded-card bg-surface p-5 shadow-raised">
            <Icon name="search" size={28} />
            <h2 className="mt-3 text-section font-semibold">No tasks match this search.</h2>
            <button
              type="button"
              className="ds-focus mt-3 inline-flex min-h-tap items-center justify-center rounded-pill bg-ink px-5 font-semibold text-on-ink disabled:opacity-50"
              onClick={clearSearch}
              disabled={controlsDisabled}
            >
              Clear search
            </button>
          </div>
        </div>
      ) : null}
      {!blocked && mode === "ready" && !activeQuery && openTasks.length === 0 ? (
        <div className="reveal mt-3 px-5" data-empty="true">
          <div className="rounded-card bg-surface p-5 shadow-raised" data-notice="plain">
            <span className="text-ink" data-empty-icon="true">
              <Icon name="check" size={28} />
            </span>
            <h2 className="mt-3 text-section font-semibold">No unfinished tasks</h2>
            <p className="mt-1 text-muted">{completedTasks.length ? "Everything is done." : "Your list is clear."}</p>
          </div>
        </div>
      ) : null}
      {!blocked && mode === "ready" && (activeQuery ? tasks.length > 0 : openTasks.length > 0) ? (
        <div className="reveal mt-3 space-y-3 px-5" data-reveal="tasks" data-late={lateCount}>
          {sections.map((section) => (
            <section key={section.key} aria-label={section.label || undefined} data-group={section.key}>
              {section.label ? (
                <h2 className={`flex min-h-tap items-center justify-between text-section font-semibold ${section.key === "late" ? "text-warn" : ""}`}>
                  <span className="flex items-center gap-2">
                    {section.key === "late" ? <Icon name="alert" size={18} /> : null}
                    {section.label}
                  </span>
                  <span className="font-medium text-muted">{section.items.length}</span>
                </h2>
              ) : null}
              <ul aria-label={activeQuery ? "Search results" : "Unfinished tasks"} className={listCard}>
                {section.items.map((task) => renderTask(task))}
              </ul>
            </section>
          ))}
        </div>
      ) : null}
      {!blocked && mode === "ready" && !activeQuery && completedTasks.length > 0 ? (
        <section aria-label="Completed" className="reveal mt-3 px-5" data-completed="true">
          <h2 className="flex min-h-tap items-center justify-between text-section font-semibold">
            <span>Completed</span>
            <span className="font-medium text-muted">{completedTasks.length}</span>
          </h2>
          <ul className={listCard}>{[...completedTasks].sort(byCreated(sortOrder)).map((task) => renderTask(task))}</ul>
        </section>
      ) : null}
      </div>
      {wide && !sheet && !panelOpen ? (
        <aside className="mt-[52px] h-fit w-[360px] shrink-0 rounded-card bg-surface p-5 shadow-raised" data-task-aside="">
          <Icon name="list" size={28} className="text-muted" />
          <h2 className="mt-3 text-section font-semibold text-muted">Select a task</h2>
        </aside>
      ) : null}
      {(() => {
        const editingTask = sheet === "edit" ? tasks.find((task) => task.id === editingId) || null : null;
        const created = editingTask ? createdLabel(editingTask.createdAt ?? Number.NaN) : "";
        const taskForm = (
          <form id="task-form" className="space-y-4" onSubmit={save}>
            {conflict ? (
              <EditConflictNotice kind={conflict.kind} noun="task" onKeep={keepMine} onLatest={loadLatest} onClose={() => { cancel(); setSelectedId(""); }} />
            ) : null}
            {editingTask?.bot ? <BotLine bot={editingTask.bot} /> : null}
            <FieldGroup label="what">
              <FieldRow>
                <label className="block text-meta text-muted" htmlFor="task-title">
                  Title
                </label>
                <input
                  id="task-title"
                  value={draft.title}
                  data-autofocus=""
                  onChange={(event) => {
                    setDraft({ ...draft, title: event.target.value });
                    if (titleError) setTitleError("");
                  }}
                  aria-invalid={titleError ? true : undefined}
                  aria-describedby={titleError ? "task-title-error" : undefined}
                  placeholder="What needs doing?"
                  inputMode="text"
                  enterKeyHint="next"
                  className={`relative z-10 h-11 min-h-[44px] font-medium ${BARE_FIELD}`}
                  autoComplete="off"
                />
                {titleError ? (
                  <p id="task-title-error" role="alert" className="pb-1.5 text-meta font-medium text-warn">
                    {titleError}
                  </p>
                ) : null}
              </FieldRow>
              {!listOpen ? (
                <FieldRow>
                  <label className="block text-meta text-muted" htmlFor="task-notes">
                    Notes
                  </label>
                  <NotesField id="task-notes" value={draft.notes} onChange={(notes) => setDraft({ ...draft, notes })} enterKeyHint="next" />
                </FieldRow>
              ) : null}
            </FieldGroup>
            {!listOpen ? (
            <FieldGroup label="when">
            {/* One row each, label on the left and the value in a well on the right. Today sits on the Due row. */}
            <FieldRow inline>
              <label className={ROW_LABEL} htmlFor="task-due">
                <Icon name="calendar" size={18} />
                Due
              </label>
              {sheet === "edit" ? (
                <button
                  type="button"
                  data-due-today="true"
                  className="-mx-1 min-h-11 min-w-11 px-2 text-meta font-medium text-accent disabled:opacity-50"
                  disabled={offline}
                  onClick={() => setDraft({ ...draft, dueDate: detroitCalendarDate(Date.now()) })}
                >
                  Today
                </button>
              ) : null}
              <div className={`relative ${ROW_WELL}`}>
                <input
                  id="task-due"
                  type="date"
                  value={draft.dueDate}
                  onChange={(event) => setDraft({ ...draft, dueDate: event.target.value })}
                  enterKeyHint="next"
                  className={`peer ${WELL_FIELD} ${draft.dueDate ? "" : "text-transparent focus:text-ink"}`}
                />
                {/* An empty date field draws a blank well (iOS) or mm/dd/yyyy (desktop); say None like the other rows.
                    The overlay ignores taps, so the native picker still opens, and it steps aside while the field has focus. */}
                {draft.dueDate ? null : (
                  <span
                    aria-hidden="true"
                    data-due-empty=""
                    className="pointer-events-none absolute inset-y-0 left-0 flex items-center px-3 text-base text-muted peer-focus:hidden"
                  >
                    None
                  </span>
                )}
              </div>
            </FieldRow>
            <FieldRow inline>
              <label className={ROW_LABEL} htmlFor="task-priority">
                <Icon name="flag" size={18} />
                Priority
              </label>
              <div className={ROW_WELL}>
                <select
                  id="task-priority"
                  value={draft.priority}
                  onChange={(event) => setDraft({ ...draft, priority: event.target.value as Draft["priority"] })}
                  className={WELL_FIELD}
                >
                  <option value="">None</option>
                  <option>High</option>
                  <option>Medium</option>
                  <option>Low</option>
                </select>
              </div>
            </FieldRow>
            </FieldGroup>
            ) : null}
            <FieldGroup label="where">
            {!listOpen ? (
            <FieldRow inline>
              <label className={ROW_LABEL} htmlFor="task-status">
                <Icon name="status" size={18} />
                Status
              </label>
              <div className={ROW_WELL}>
                <select
                  id="task-status"
                  value={draft.status}
                  onChange={(event) => setDraft({ ...draft, status: event.target.value as Status })}
                  className={WELL_FIELD}
                >
                  <option>To do</option>
                  <option>Doing</option>
                  <option>Blocked</option>
                  {sheet === "edit" ? <option>Done</option> : null}
                </select>
              </div>
            </FieldRow>
            ) : null}
            <div className="field-row px-4 py-1.5">
            <TaskListMenu
              value={draft.project}
              label={draft.project ? resolveTaskList(draft.project, lists).label : "None"}
              lists={lists}
              legacy={[...new Set(tasks.map((task) => task.project).filter((project): project is string => Boolean(project) && !lists.some((list) => list.id === project)))]}
              open={listOpen}
              name={newListName}
              color={newListColor || nextPaletteColor(lists)}
              colorOpen={colorOpen}
              error={listError}
              onToggle={() => (listOpen ? setListOpen(false) : openListMenu())}
              onPick={(project) => {
                setDraft({ ...draft, project });
                setListOpen(false);
              }}
              onName={setNewListName}
              onColor={setNewListColor}
              onToggleColor={() => setColorOpen((open) => !open)}
              onAdd={() => void addList()}
              onManage={() => {
                setListOpen(false);
                setManage("home");
                setManageError("");
              }}
            />
            </div>
            </FieldGroup>
            {created && !listOpen ? <p data-created="" className="px-4 text-meta text-muted">{created}</p> : null}
            {formError ? (
              <p role="alert" className="text-meta font-medium text-warn">
                {formError}
              </p>
            ) : null}
            {sheet === "edit" && !wide && !overlayOn ? <DeleteRow onClick={() => setConfirmDelete(true)} disabled={offline} /> : null}
          </form>
        );
        const overlayBody = overlayHold === "error" ? (
          <LoadError onRetry={() => void load()} />
        ) : overlayHold === "skel" ? (
          <div data-skeleton="task" aria-busy="true" className="px-5 py-4">
            <TextLine height={24} width={180} />
            <TextLine height={12} width={120} className="mt-3" />
            <TextLine height={13} width={160} className="mt-3" />
            <TextLine height={24} width={280} className="mt-5" />
          </div>
        ) : sheet === "edit" ? (
          <div className="px-5 py-4">
            {taskForm}
            <DeleteRow onClick={() => { if (!panelOffline) setConfirmDelete(true); }} disabled={panelOffline} />
          </div>
        ) : selectedTask ? (() => {
          const today = detroitToday();
          const list = selectedTask.project ? resolveTaskList(selectedTask.project, lists) : null;
          const listColor = selectedTask.project ? lists.find((item) => item.id === selectedTask.project)?.color ?? null : null;
          const overdue = Boolean(selectedTask.dueDate && selectedTask.status !== "Done" && selectedTask.dueDate < today);
          const statusColor = STATUS_VAR[selectedTask.status] || "var(--muted)";
          return (
          <div className="space-y-4 px-5 py-4" data-task-detail="true">
            <FieldGroup label="facts">
              <FactRow icon="status" label="Status" fact="status">
                <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: statusColor }} />
                <span data-status={selectedTask.status} className="font-medium">{selectedTask.status}</span>
              </FactRow>
              {list ? (
                <FactRow icon="list" label="List" fact="list">
                  <Swatch color={listColor} size={12} />
                  <span className="truncate">{list.label}</span>
                </FactRow>
              ) : null}
              {selectedTask.dueDate ? (
                <FactRow icon="calendar" label="Due" fact="due">
                  <span data-overdue={overdue ? "true" : undefined} className={overdue ? "font-medium text-warn" : ""}>
                    {dueLabel(selectedTask.dueDate, today).replace(/^Due /, "")}
                    {overdue ? " · Overdue" : ""}
                  </span>
                </FactRow>
              ) : null}
              {selectedTask.priority ? (
                <FactRow icon="flag" label="Priority" fact="priority">
                  {selectedTask.priority}
                </FactRow>
              ) : null}
            </FieldGroup>
            {overlayHold === "empty" ? (
              <FieldGroup label="notes">
                <p className="px-4 py-3 text-body text-muted" data-state="empty">No notes.</p>
              </FieldGroup>
            ) : selectedTask.notes ? (
              <FieldGroup label="notes">
                <div className="px-4 py-3" data-fact="notes">
                  <p className="flex items-center gap-1.5 text-meta text-muted">
                    <Icon name="note" size={14} />
                    Notes
                  </p>
                  <p className="mt-1 whitespace-pre-wrap break-words text-body text-ink">{selectedTask.notes}</p>
                </div>
              </FieldGroup>
            ) : null}
            {selectedTask.bot ? <BotLine bot={selectedTask.bot} /> : null}
            <button
              type="button"
              disabled={panelOffline}
              onClick={() => void (selectedTask.status === "Done" ? reopenTask(selectedTask) : completeTask(selectedTask))}
              className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-ink px-4 text-body font-medium text-page disabled:opacity-40"
            >
              {selectedTask.status === "Done" ? null : <Icon name="check" size={18} />}
              {selectedTask.status === "Done" ? "Reopen" : "Mark done"}
            </button>
            {panelOffline ? (
              <p role="status" data-state="offline" className="rounded-2xl bg-table-header px-4 py-3 text-left text-body text-ink dark:bg-white/10">
                You are offline.
              </p>
            ) : null}
          </div>
          );
        })() : null;
        const panel = (panelWide: boolean) => (
          <OverlayPanel
            wide={panelWide}
            depth={sheet === "edit" ? 1 : 0}
            title={sheet === "edit" ? "Edit task" : selectedTask?.title || "Task"}
            onClose={closeOverlay}
            onBack={sheet === "edit" && selectedId ? closeForm : undefined}
            form={sheet === "edit"}
            confirming={confirmDelete}
            slim={sheet === "edit"}
            sheet={sheet === "edit"}
            action={sheet === "edit" ? (
              <button type="submit" form="task-form" disabled={offline || saving || panelOffline || conflict?.kind === "gone"} className="inline-flex h-11 min-w-11 items-center justify-center bg-transparent p-0 disabled:opacity-50">
                <span className="inline-flex h-8 items-center justify-center rounded-xl bg-brand px-3.5 text-body font-medium text-on-brand">{saving ? "Saving…" : "Save"}</span>
              </button>
            ) : (
              <button type="button" disabled={panelOffline} onClick={() => { if (selectedTask && !panelOffline) openEdit(selectedTask); }} className={`inline-flex h-11 items-center px-2 text-body font-medium ${panelOffline ? "text-muted opacity-50" : "text-accent"}`}>
                Edit
              </button>
            )}
          >
            {overlayBody}
          </OverlayPanel>
        );
        return (
          <>
            {sheet && !manage && (!overlayOn || sheet === "add") ? (
              <Sheet
                title={sheet === "edit" ? "Edit task" : "Add a task"}
                onClose={cancel}
                frame
                dock={wide ? "panel" : "sheet"}
                header="slim"
                titleClassName="text-section font-medium"
                formId="task-form"
                saveLabel={saving ? "Saving…" : "Save"}
                saveDisabled={offline || saving || (sheet === "edit" && conflict?.kind === "gone")}
                aside={
                  wide && sheet === "edit" ? (
                    <button
                      type="button"
                      className="inline-flex min-h-11 min-w-11 items-center justify-center px-2 text-body font-medium text-warn disabled:opacity-50"
                      onClick={() => setConfirmDelete(true)}
                      disabled={offline}
                    >
                      Delete
                    </button>
                  ) : null
                }
              >
                {taskForm}
              </Sheet>
            ) : null}
            {panelOpen && !manage && wide ? panel(true) : null}
            {panelOpen && !manage && !wide ? panel(false) : null}
          </>
        );
      })()}
      {manage ? (
        <ManageLists
          lists={lists}
          mode={manage}
          name={editName}
          color={editColor}
          error={manageError}
          moved={editList ? lists.find((list) => list.id === editList.id)?.count ?? 0 : 0}
          wide={wide}
          saving={manageSaving}
          overlay={overlayOn}
          offline={panelOffline || offline}
          selectedId={editList?.id || ""}
          onClose={() => setManage(null)}
          onNew={() => {
            if (offline || panelOffline) return;
            setManage(null);
            openListMenu();
          }}
          onOpen={(list) => {
            if (offline || panelOffline) return;
            setEditList(list);
            setEditName(list.name);
            setEditColor(list.color);
            setManageError("");
            window.setTimeout(() => setManage("edit"), 0);
          }}
          onName={setEditName}
          onColor={setEditColor}
          onSave={() => void saveListEdit()}
          onAskDelete={() => {
            if (offline || panelOffline) return;
            setManageError("");
            setManage("delete");
          }}
          onDelete={() => void removeList()}
          onBack={() => {
            setManageError("");
            setManage(manage === "delete" ? "edit" : "home");
          }}
        />
      ) : null}
      {overlayOn && confirmDelete ? (
        <ConfirmDialog title="Delete this task?" onCancel={() => setConfirmDelete(false)} onConfirm={() => void removeTask()} />
      ) : null}
      {!overlayOn && confirmDelete ? (
        <div id="delete-dialog" className="scrim scrim-enter fixed inset-0 z-50 flex items-end justify-center p-4 pb-[calc(var(--primary-nav-height,84px)+28px)]" role="alertdialog" aria-labelledby="delete-title">
          <div className="card dialog-enter w-full max-w-phone p-5 shadow-overlay">
            <h2 id="delete-title" className="text-section font-medium">Delete this task?</h2>
            {formError ? <p role="alert" className="mt-2 text-meta font-medium text-warn">{formError}</p> : null}
            <button type="button" autoFocus className="mt-5 flex min-h-12 w-full items-center justify-center rounded-xl bg-warn text-body font-medium text-on-warn" onClick={() => void removeTask()}>
              Delete
            </button>
            <button type="button" className="mt-2 flex min-h-12 w-full items-center justify-center rounded-xl border border-ink text-body font-medium" onClick={() => setConfirmDelete(false)}>
              Cancel
            </button>
          </div>
        </div>
      ) : null}
      <UndoNote swipe={swipe} noun="Task" wide={wide} />
      {doneNote && !swipe.note && !swipe.error ? (
        <div className={`pointer-events-none fixed inset-x-0 z-40 flex justify-center px-4 ${wide ? "bottom-6" : "bottom-[calc(var(--primary-nav-height,84px)+12px)]"}`}>
          <div role="status" data-done-note={doneNote.id} className="reveal pointer-events-auto flex min-h-tap w-full max-w-md items-center justify-between gap-3 rounded-card bg-surface pl-4 font-outfit text-ui-16 font-medium shadow-floating">
            <span className="flex min-w-0 items-center gap-2">
              <Icon name="check" size={20} className="shrink-0" />
              <span className="truncate">Done</span>
            </span>
            <button type="button" aria-label={`Undo done: ${doneNote.title}`} disabled={offline} onClick={() => { const task = doneNote; setDoneNote(null); void reopenTask(task); }} className="ds-focus inline-flex min-h-tap shrink-0 items-center gap-1.5 rounded-pill px-4 font-semibold text-accent disabled:opacity-50">
              <Icon name="undo" size={18} />
              Undo
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
