"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { addDays, hiddenBucketsLabel, isRealYmd, money, removeBucketDetail, spendCents, weekLabel, weekStart } from "../lib/finance.mjs";
import { showMonthBudget } from "../lib/live-pages.mjs";
import { capField, capsDraftLine, capsPayload, capsView, reloadAfterCapsSave } from "../lib/caps-view.mjs";
import { categoryBar, OVER_FILL } from "../lib/spending-bars.mjs";
import { weekSplit, weekTotalLine } from "../lib/spending-week.mjs";
import { readOverlayHold } from "../lib/overlay-motion.mjs";
import { readSkeletonHold } from "../lib/skeleton-gate.mjs";
import { CategoryMark } from "./CategoryMark";
import { type CategoryDetail } from "./FinanceCategory";
import { FinanceCompare } from "./FinanceCompare";
import { FinanceTabs } from "./FinanceTabs";
import { Icon } from "./Icon";
import { useOverlayHolds, useOverlays, useProductionNav, useSkeletonHolds, useSkeletons } from "./LivePages";
import { ConfirmDialog, OverlayPanel } from "./OverlayPanel";
import { useSkeletonPhase } from "./SkeletonHold";
import { useTabRecall, useTabRemember } from "../lib/use-tab-memory";
import { LoadError, RefreshBar, SpendingSkeleton } from "./Skeleton";
import { Wordmark } from "./Brand";
import { monthVerdict, screenToday, weekVerdict } from "../lib/verdicts.mjs";

type Month = {
  label?: string;
  spentCents: number;
  planCents: number | null;
  percent: number | null;
  saved?: boolean;
  day?: number;
  days?: number;
};

type CategoryRow = {
  slug: string;
  name: string;
  color?: string;
  spentCents: number;
  capCents?: number | null;
  estimate?: boolean;
  percent?: number | null;
  status?: string;
};

type Snapshot = {
  period?: string;
  label: string;
  /** Everything spent this period: uncapped buckets and uncategorized included, hidden buckets left out. */
  spentCents: number;
  /** Spending in buckets that have a cap or estimate: the part compared against budgetCents. */
  cappedSpentCents?: number;
  budgetCents?: number;
  weekStart?: string;
  thisWeek?: string;
  previousWeek?: string | null;
  nextWeek?: string | null;
  /** The Detroit day the answer was read for (asOf included), for the week's verdict. */
  today?: string;
  aside?: string;
  budgetLabel?: string;
  categories: CategoryRow[];
};

type Bucket = {
  slug: string;
  name: string;
  color?: string;
  hidden: boolean;
  /** The bucket's weekly cap when it is in the caps envelope, else null. */
  weeklyCapCents?: number | null;
  spentCents?: number;
  movedCents?: number;
};

type Txn = {
  id: string;
  payee: string;
  amountCents: number;
  date: string;
  category: string | null;
  type: string;
  meta: string;
  corrected: boolean;
  uncategorized: boolean;
  /** FN-8: left out of spending; listed with a quiet Excluded and counted as $0 by spendCents. */
  excluded?: boolean;
  accountMask?: string;
  note?: string | null;
  tags?: string[];
};

const VERDICT_TONE = { plain: "text-muted", warn: "text-warn", gain: "text-gain" } as const;

/** FR: an empty week or month says what will show up, and who fills it. */
function EmptySpending({ when }: { when: "week" | "month" }) {
  return (
    <div className="py-16 text-center" data-state="empty">
      <p className="text-body">Nothing spent yet this {when}.</p>
      <p className="mx-auto mt-1 max-w-[320px] text-meta text-muted">Bank transactions show up here as they post, or add one yourself on Transactions.</p>
    </div>
  );
}

function txnMoney(cents: number) {
  const sign = cents < 0 ? "−" : cents > 0 ? "+" : "";
  return `${sign}$${(Math.abs(cents) / 100).toFixed(2)}`;
}

function dayText(ymd: string) {
  const parsed = new Date(`${ymd}T12:00:00-05:00`);
  if (Number.isNaN(parsed.getTime())) return ymd;
  return new Intl.DateTimeFormat("en-US", { timeZone: "America/Detroit", weekday: "short", month: "short", day: "numeric" }).format(parsed);
}

function dollars(cents: number) {
  return (cents / 100).toFixed(2).replace(/\.00$/, "");
}

function parseBudget(value: string) {
  const text = value.trim();
  if (text === "") return { ok: true as const, cents: null };
  if (text.startsWith("-") || text.startsWith("−")) return { ok: false as const, cents: null, detail: "Can’t be negative." };
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return { ok: false as const, cents: null, detail: "Enter an amount." };
  return { ok: true as const, cents: Math.round(Number(text) * 100) };
}

function budgetMeta(item: { spentCents: number; capCents?: number | null; estimate?: boolean }) {
  const spent = money(item.spentCents);
  if (!item.capCents) return spent;
  return `${spent} of ${money(item.capCents)}${item.estimate ? " estimate" : ""}`;
}

function rowWhen(meta: string) {
  return meta.split(" · ")[0]?.trim() || "";
}

function signed(cents: number) {
  const text = money(Math.abs(cents), true);
  if (cents > 0) return `+${text}`;
  if (cents < 0) return `−${text}`;
  return text;
}

/** Mirrors the server: comma-separated, trimmed, a leading # dropped, case-insensitive duplicates removed. */
function tagList(text: string) {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const part of text.split(",")) {
    const tag = part.trim().replace(/\s+/g, " ").replace(/^#+/, "");
    if (!tag || seen.has(tag.toLowerCase())) continue;
    seen.add(tag.toLowerCase());
    tags.push(tag);
  }
  return tags;
}

const FIELD = "mt-1 h-11 w-full min-w-0 rounded-xl border border-line bg-page px-3 text-base outline-none focus:border-2 focus:border-ink";

function categoryUrl(slug: string) {
  return "/api/finance/categories/" + encodeURIComponent(slug);
}

function hrefFor(search: URLSearchParams, patch: (next: URLSearchParams) => void) {
  const next = new URLSearchParams(search.toString());
  patch(next);
  const query = next.toString();
  return query ? `/finance/spending?${query}` : "/finance/spending";
}

type SpendingMemory = { snapshot: Snapshot; month: Month | null; txns: Txn[]; buckets: Bucket[] };

function spendingMemoryKey(asOf: string, period: string, week: string) {
  return `spending|${asOf}|${period}|${period === "week" ? week : ""}`;
}

export function FinanceSpending() {
  const router = useRouter();
  const search = useSearchParams();
  const asOf = search.get("asOf") || "";
  const selectedId = search.get("txn") || "";
  const cat = search.get("cat") || "";
  const explicitPeriod = search.get("period");
  const weekParam = search.get("week") || "";
  const period = explicitPeriod === "week" ? "week" : "month";
  // Edit caps is a sheet over the week view, kept in the URL so /finance/caps can open it and back closes it.
  const capsOpen = period === "week" && search.get("edit") === "caps";
  const production = useProductionNav();
  const skeletonOn = useSkeletons();
  const holdsOn = useSkeletonHolds();
  const hold = readSkeletonHold(search, holdsOn);
  const overlayOn = useOverlays();
  const overlayHold = readOverlayHold(search, useOverlayHolds());
  // XL: the last view, kept in memory, so a tab switch back shows it at once and refreshes behind it.
  const memoryKey = spendingMemoryKey(asOf, period, weekParam);
  const recalled = useTabRecall<SpendingMemory>(memoryKey);
  // The key the data on screen was loaded for: a step to another week or period keeps the old figures up until
  // the new ones land, and those must not be kept under the new key.
  const loadedFor = useRef(recalled ? memoryKey : "");
  const recalledKey = useRef(recalled ? memoryKey : "");
  const [snapshot, setSnapshot] = useState<Snapshot | null>(recalled?.snapshot ?? null);
  const [month, setMonth] = useState<Month | null>(recalled?.month ?? null);
  const [txns, setTxns] = useState<Txn[]>(() => recalled?.txns ?? []);
  const [failed, setFailed] = useState(false);
  const [tone, setTone] = useState("");
  const [wide, setWide] = useState(false);
  const [revision, setRevision] = useState(0);
  const [editing, setEditing] = useState(false);
  const [draftCategory, setDraftCategory] = useState("");
  const [transfer, setTransfer] = useState(false);
  const [draftPayee, setDraftPayee] = useState("");
  const [draftNote, setDraftNote] = useState("");
  const [draftTags, setDraftTags] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [drill, setDrill] = useState<CategoryDetail | null>(null);
  const [drillMessage, setDrillMessage] = useState("");
  const [drillTick, setDrillTick] = useState(0);
  const [budgetsOpen, setBudgetsOpen] = useState(false);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [budgetError, setBudgetError] = useState("");
  const [budgetField, setBudgetField] = useState("");
  const [budgetSaving, setBudgetSaving] = useState(false);
  const [panelTxn, setPanelTxn] = useState("");
  const [buckets, setBuckets] = useState<Bucket[]>(() => recalled?.buckets ?? []);
  const kept = useMemo<SpendingMemory | null>(() => (snapshot ? { snapshot, month, txns, buckets } : null), [snapshot, month, txns, buckets]);
  useTabRemember(memoryKey, kept, Boolean(kept) && loadedFor.current === memoryKey);
  const [bucketsOpen, setBucketsOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [bucketMode, setBucketMode] = useState<"list" | "add" | "rename">("list");
  const [bucketSlug, setBucketSlug] = useState("");
  const [bucketName, setBucketName] = useState("");
  const [bucketError, setBucketError] = useState("");
  const [bucketSaving, setBucketSaving] = useState(false);
  const [removeSlug, setRemoveSlug] = useState("");
  // Hide/Show waits for its answer; a second tap on the same bucket meanwhile does nothing (no double send).
  const [hiding, setHiding] = useState<Set<string>>(() => new Set());
  const hidingRef = useRef<Set<string>>(new Set());
  const [capFields, setCapFields] = useState<Record<string, string>>({});
  const [capsError, setCapsError] = useState("");
  const [capsField, setCapsField] = useState("");
  const [capsSaving, setCapsSaving] = useState(false);
  const capsSeeded = useRef(false);
  const capsIdem = useRef("");
  const idempotency = useRef("");
  const bucketIdem = useRef("");
  const confirmRef = useRef<HTMLDivElement>(null);
  const pending = !snapshot && !failed && hold !== "refresh" && hold !== "empty" && hold !== "error" && hold !== "skel";
  const { phase, refreshing, restart } = useSkeletonPhase(skeletonOn, hold, pending, Boolean(snapshot) || hold === "refresh" || hold === "empty", failed && !snapshot);
  // Once the skeleton is up it stays its minimum (lib/skeleton-gate.mjs), even if the data is already here.
  const bones = skeletonOn && (hold === "skel" || phase === "skeleton");
  const offline = tone === "offline";
  const panelOffline = overlayHold === "offline" || offline;
  // A failed load ends the skeleton first (after its minimum), so the error replaces it in place.
  const showError = !offline && ((skeletonOn && hold === "error") || (failed && !snapshot && !(skeletonOn && phase === "skeleton")));
  const showEmptyHold = skeletonOn && hold === "empty";

  const loadTicket = useRef(0);
  const bucketsFor = useRef("");
  const hiddenRef = useRef<Set<string>>(new Set((recalled?.buckets ?? []).filter((item) => item.hidden).map((item) => item.slug)));

  const loadBuckets = useCallback(async (bucketKey = "") => {
    const bucketQuery = new URLSearchParams();
    if (asOf) bucketQuery.set("asOf", asOf);
    const bucketResponse = await fetch(`/api/finance/buckets${bucketQuery.size ? `?${bucketQuery.toString()}` : ""}`, { cache: "no-store" });
    if (!bucketResponse.ok) throw new Error("buckets");
    const bucketBody = (await bucketResponse.json()) as { buckets?: Bucket[] };
    const list = Array.isArray(bucketBody.buckets) ? bucketBody.buckets : [];
    hiddenRef.current = new Set(list.filter((item) => item.hidden).map((item) => item.slug));
    setBuckets(list);
    if (bucketKey) bucketsFor.current = bucketKey;
    return hiddenRef.current;
  }, [asOf]);

  // bucketKey: the effect passes one so a week step can skip re-reading buckets it already has.
  // Calls after an edit pass none, so buckets are always re-read then.
  const load = useCallback(async (bucketKey = "") => {
    const ticket = ++loadTicket.current;
    if (period !== "week") {
      const hidden = await loadBuckets(bucketKey);
      const visibleTxn = (row: Txn) => !row.category || !hidden.has(row.category);
      const params = new URLSearchParams();
      if (asOf) params.set("asOf", asOf);
      const response = await fetch(`/api/finance/spending/month${params.size ? `?${params.toString()}` : ""}`, { cache: "no-store" });
      if (!response.ok) throw new Error("month");
      const body = (await response.json()) as Snapshot & { month?: Month | null; transactions?: Txn[] };
      if (ticket !== loadTicket.current) return;
      loadedFor.current = spendingMemoryKey(asOf, period, weekParam);
      recalledKey.current = "";
      setSnapshot({
        period: "month",
        label: body.label,
        spentCents: body.spentCents,
        cappedSpentCents: body.cappedSpentCents,
        budgetCents: body.budgetCents,
        weekStart: body.weekStart,
        aside: body.aside,
        budgetLabel: body.budgetLabel,
        categories: body.categories,
      });
      setMonth(body.month ?? null);
      setTxns((Array.isArray(body.transactions) ? body.transactions : []).filter(visibleTxn));
      setFailed(false);
      return;
    }
    // Week view: one call per step (the week's categories). The month list and header are not shown here,
    // so the month transaction walk and the overview read are skipped. Buckets load once, alongside.
    const bucketsDone: Promise<unknown> =
      !bucketKey || bucketsFor.current !== bucketKey ? loadBuckets(bucketKey).then(() => null, (error: unknown) => error) : Promise.resolve(null);
    const params = new URLSearchParams();
    if (asOf) params.set("asOf", asOf);
    params.set("period", "week");
    if (weekParam) params.set("week", weekParam);
    const response = await fetch(`/api/finance/categories?${params.toString()}`, { cache: "no-store" });
    if (!response.ok) throw new Error("categories");
    const body = (await response.json()) as Snapshot;
    if (ticket === loadTicket.current) {
      loadedFor.current = spendingMemoryKey(asOf, period, weekParam);
      recalledKey.current = "";
      setSnapshot(body);
      setFailed(false);
    }
    const bucketError = await bucketsDone;
    if (bucketError) throw bucketError;
  }, [asOf, period, weekParam, loadBuckets]);

  useEffect(() => {
    const media = window.matchMedia("(min-width: 1024px)");
    const apply = () => setWide(media.matches);
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, []);

  useEffect(() => {
    if (!removeSlug) return;
    const node = confirmRef.current;
    const buttons = () => [...(node?.querySelectorAll<HTMLElement>("button") ?? [])].filter((el) => !el.hasAttribute("disabled"));
    buttons().find((el) => el.textContent?.trim() === "Cancel")?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!bucketSaving) {
          setRemoveSlug("");
          setBucketError("");
        }
        return;
      }
      if (event.key !== "Tab") return;
      const items = buttons();
      if (!items.length) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const index = items.indexOf(document.activeElement as HTMLElement);
      const next = event.shiftKey ? (index <= 0 ? items.length - 1 : index - 1) : index < 0 || index === items.length - 1 ? 0 : index + 1;
      items[next]?.focus();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [removeSlug, bucketSaving]);

  useEffect(() => {
    const onOffline = () => setTone("offline");
    const onOnline = () => setTone("");
    setTone(typeof navigator !== "undefined" && navigator.onLine === false ? "offline" : "");
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
    };
  }, []);

  useEffect(() => {
    if (skeletonOn && (hold === "skel" || hold === "error")) return;
    let gone = false;
    void load(`${asOf}|${revision}`).catch(() => {
      if (gone) return;
      if (typeof navigator !== "undefined" && navigator.onLine === false) setTone("offline");
      // A background refresh of the view kept from an earlier visit keeps that view up instead of an error.
      if (recalledKey.current && recalledKey.current === memoryKey && loadedFor.current === memoryKey) return;
      setFailed(true);
    });
    return () => {
      gone = true;
    };
  }, [load, asOf, revision, skeletonOn, hold, memoryKey]);

  function retry() {
    setFailed(false);
    // Only a first load that failed goes back through the skeleton; a failed week keeps the screen up.
    if (!snapshot) restart();
    setRevision((value) => value + 1);
  }

  useEffect(() => {
    setPanelTxn("");
    setBudgetsOpen(false);
    setBudgetError("");
  }, [cat]);

  useEffect(() => {
    if (!cat || selectedId || budgetsOpen || panelTxn) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      const next = new URLSearchParams(window.location.search);
      next.delete("cat");
      const query = next.toString();
      router.replace(query ? `/finance/spending?${query}` : "/finance/spending", { scroll: false });
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [cat, selectedId, budgetsOpen, panelTxn, router]);

  useEffect(() => {
    if (!cat) {
      setDrill(null);
      return;
    }
    const weekId = weekParam || snapshot?.weekStart || "";
    if (!weekId) return;
    const params = new URLSearchParams();
    if (asOf) params.set("asOf", asOf);
    params.set("period", period === "week" ? "week" : "month");
    let gone = false;
    void fetch(`/api/finance/weeks/${weekId}/categories/${encodeURIComponent(cat)}?${params.toString()}`, { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("category");
        const body = (await response.json()) as CategoryDetail;
        if (!gone) {
          setDrill(body);
          setDrillMessage("");
        }
      })
      .catch(() => {
        if (!gone) setDrillMessage("Finance is unavailable.");
      });
    return () => {
      gone = true;
    };
  }, [cat, period, asOf, weekParam, snapshot?.weekStart, drillTick]);

  useEffect(() => {
    if (!budgetsOpen || !overlayOn || !cat || period !== "month") return;
    const frame = window.requestAnimationFrame(() => {
      document.getElementById(`budget-${cat}`)?.scrollIntoView({ block: "center", inline: "nearest" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [budgetsOpen, overlayOn, cat, period]);

  function go(patch: (next: URLSearchParams) => void) {
    router.push(hrefFor(search, patch), { scroll: false });
  }

  const bySpend = (left: CategoryRow, right: CategoryRow) => right.spentCents - left.spentCents || (left.name < right.name ? -1 : 1);
  // Rows that carry spending. Their figures add up to the headline total (hidden buckets are out of both).
  const rows = (snapshot?.categories || []).filter((item) => item.spentCents !== 0).sort(bySpend);
  const spent = snapshot?.spentCents ?? 0;
  const listSpent = txns.reduce((sum, row) => sum + spendCents(row), 0);
  const planOn = showMonthBudget(production, month);
  const showBody = !bones && !showError && !showEmptyHold && Boolean(snapshot);
  const selected = txns.find((row) => row.id === selectedId) || null;
  const nextType = transfer ? "transfer" : selected?.type === "refund" ? "refund" : "expense";
  const nextCategory = transfer ? null : draftCategory || null;
  const nextPayee = draftPayee.trim().replace(/\s+/g, " ");
  const nextNote = draftNote.trim();
  const nextTags = tagList(draftTags);
  const coreChanged = Boolean(selected) && (nextType !== selected?.type || nextCategory !== (selected?.category || null) || nextPayee !== selected?.payee);
  const notesChanged = Boolean(selected) && (nextNote !== (selected?.note || "") || nextTags.join("\n") !== (selected?.tags || []).join("\n"));
  const changed = (coreChanged || notesChanged) && Boolean(nextPayee);
  const canSave = changed && !saving && !panelOffline;
  const categoryChoices = (snapshot?.categories || []).filter((item) => item.slug !== "uncategorized");

  useEffect(() => {
    setEditing(false);
    setError("");
    setSaving(false);
  }, [selectedId]);

  function openEdit() {
    if (!selected || panelOffline) return;
    setDraftCategory(selected.category || "");
    setTransfer(selected.type === "transfer");
    setDraftPayee(selected.payee);
    setDraftNote(selected.note || "");
    setDraftTags((selected.tags || []).join(", "));
    setError("");
    setEditing(true);
  }

  function closeEdit() {
    setEditing(false);
    setError("");
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!canSave || !selected) return;
    setSaving(true);
    setError("");
    const leaving = nextType === "transfer";
    try {
      const response = await fetch(`/api/finance/transactions/${selected.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        // Send the core fields only when one of them changed, so a note or tags edit
        // does not become a correction on an imported row.
        body: JSON.stringify({
          ...(coreChanged
            ? { payee: nextPayee, amountCents: selected.amountCents, date: selected.date, type: nextType, category: nextCategory }
            : {}),
          ...(notesChanged ? { note: nextNote, tags: nextTags } : {}),
        }),
      });
      const body = (await response.json().catch(() => ({}))) as { detail?: string };
      if (!response.ok) {
        setError(body.detail || "Couldn’t save.");
        return;
      }
      await load();
      setEditing(false);
      if (leaving) go((next) => next.delete("txn"));
    } catch {
      setError("Couldn’t save.");
    } finally {
      setSaving(false);
    }
  }

  function categoryName(slug: string | null) {
    if (!slug) return "Uncategorized";
    return snapshot?.categories.find((item) => item.slug === slug)?.name || slug;
  }

  const budgetRows = (snapshot?.categories || []).filter((item) => item.slug !== "uncategorized");
  const listedCat = snapshot?.categories.find((item) => item.slug === cat) || null;
  const metaSource = drill
    ? { spentCents: drill.spentCents, capCents: drill.capCents, estimate: drill.estimate ?? listedCat?.estimate }
    : listedCat;
  const openPanelTxn = drill?.rows.find((row) => row.id === panelTxn) || null;
  const categoryTitle = drill?.name || listedCat?.name || "Category";

  function openBudgets(defer = false) {
    if (!snapshot || period !== "month" || panelOffline) return;
    const next: Record<string, string> = {};
    for (const item of snapshot.categories) {
      if (item.slug === "uncategorized") continue;
      next[item.slug] = item.capCents == null ? "" : dollars(item.capCents);
    }
    setFields(next);
    setBudgetError("");
    setBudgetField("");
    setPanelTxn("");
    if (selectedId) go((nextParams) => nextParams.delete("txn"));
    if (defer) window.setTimeout(() => setBudgetsOpen(true), 0);
    else setBudgetsOpen(true);
  }

  function closeBudgets() {
    setBudgetsOpen(false);
    setBudgetError("");
    setBudgetField("");
  }

  function openBuckets() {
    if (!snapshot || panelOffline) return;
    setBucketMode("list");
    setBucketError("");
    setBucketName("");
    setBudgetsOpen(false);
    setPanelTxn("");
    if (selectedId || cat) {
      go((next) => {
        next.delete("txn");
        next.delete("cat");
      });
    }
    setBucketsOpen(true);
  }

  function closeBuckets() {
    if (removeSlug) return;
    setBucketsOpen(false);
    setBucketMode("list");
    setBucketError("");
    setBucketName("");
  }

  function closeRemove() {
    if (bucketSaving) return;
    setRemoveSlug("");
    setBucketError("");
  }

  async function setHidden(slug: string, hidden: boolean) {
    if (hidingRef.current.has(slug)) return;
    hidingRef.current.add(slug);
    setHiding(new Set(hidingRef.current));
    setBucketError("");
    try {
      const response = await fetch(categoryUrl(slug), {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ hidden }),
      });
      const body = (await response.json().catch(() => ({}))) as { detail?: string };
      if (!response.ok) {
        setBucketError(body.detail || "Couldn’t save.");
        return;
      }
      await load();
    } catch {
      setBucketError("Couldn’t save.");
    } finally {
      hidingRef.current.delete(slug);
      setHiding(new Set(hidingRef.current));
    }
  }

  async function saveBucket(event: FormEvent) {
    event.preventDefault();
    const name = bucketName.trim().replace(/\s+/g, " ");
    if (!name) {
      setBucketError("Enter a name.");
      return;
    }
    setBucketSaving(true);
    setBucketError("");
    const creating = bucketMode === "add";
    try {
      const response = await fetch(creating ? "/api/finance/categories" : categoryUrl(bucketSlug), {
        method: creating ? "POST" : "PATCH",
        headers: {
          "content-type": "application/json",
          ...(creating ? { "idempotency-key": bucketIdem.current || (bucketIdem.current = crypto.randomUUID()) } : {}),
        },
        body: JSON.stringify({ name }),
      });
      const body = (await response.json().catch(() => ({}))) as { detail?: string };
      if (!response.ok) {
        setBucketError(body.detail || "Couldn’t save.");
        return;
      }
      bucketIdem.current = "";
      setBucketMode("list");
      setBucketName("");
      await load();
    } catch {
      setBucketError("Couldn’t save.");
    } finally {
      setBucketSaving(false);
    }
  }

  async function confirmRemove() {
    if (!removeSlug || bucketSaving) return;
    setBucketSaving(true);
    setBucketError("");
    try {
      const response = await fetch(categoryUrl(removeSlug), { method: "DELETE" });
      const body = (await response.json().catch(() => ({}))) as { detail?: string };
      if (!response.ok) {
        setBucketError(body.detail || "Couldn’t remove.");
        return;
      }
      setRemoveSlug("");
      await load();
    } catch {
      setBucketError("Couldn’t remove.");
    } finally {
      setBucketSaving(false);
    }
  }

  const caps = capsView(buckets);
  const capsLine = capsDraftLine(caps, capFields);

  // Fill the fields once per opening, from the caps the buckets came with (hidden buckets included).
  useEffect(() => {
    if (!capsOpen) {
      capsSeeded.current = false;
      return;
    }
    if (capsSeeded.current || !snapshot || !buckets.length) return;
    capsSeeded.current = true;
    const next: Record<string, string> = {};
    for (const bucket of capsView(buckets).rows) next[bucket.slug] = capField(bucket.weeklyCapCents ?? 0);
    setCapFields(next);
    setCapsError("");
    setCapsField("");
  }, [capsOpen, snapshot, buckets]);

  function openCaps() {
    if (!snapshot || panelOffline) return;
    setBucketsOpen(false);
    setPanelTxn("");
    go((next) => {
      next.set("edit", "caps");
      next.delete("cat");
      next.delete("txn");
    });
  }

  function closeCaps() {
    if (capsSaving) return;
    setCapsError("");
    setCapsField("");
    const next = new URLSearchParams(window.location.search);
    next.delete("edit");
    const query = next.toString();
    router.replace(query ? `/finance/spending?${query}` : "/finance/spending", { scroll: false });
  }

  async function saveCaps(event: FormEvent) {
    event.preventDefault();
    if (capsSaving || panelOffline) return;
    const payload = capsPayload(caps, capFields);
    if (!payload.ok) {
      setCapsError(payload.detail || "Enter an amount.");
      setCapsField(payload.field || "");
      document.getElementById(`cap-${payload.field}`)?.focus();
      return;
    }
    setCapsSaving(true);
    setCapsError("");
    try {
      const response = await fetch("/api/finance/caps", {
        method: "PATCH",
        headers: { "content-type": "application/json", "idempotency-key": capsIdem.current || (capsIdem.current = crypto.randomUUID()) },
        body: JSON.stringify({ caps: payload.caps }),
      });
      const body = (await response.json().catch(() => ({}))) as { detail?: string; field?: string };
      if (!response.ok) {
        setCapsError(body.detail || "Couldn’t save.");
        setCapsField(body.field || "");
        if (body.field) document.getElementById(`cap-${body.field}`)?.focus();
        return;
      }
      capsIdem.current = "";
      // The caps are saved now; a failed reload shows the week's load error, not a save failure.
      const after = await reloadAfterCapsSave(() => load());
      if (!after.reloaded) setFailed(true);
      const next = new URLSearchParams(window.location.search);
      next.delete("edit");
      const query = next.toString();
      router.replace(query ? `/finance/spending?${query}` : "/finance/spending", { scroll: false });
    } catch {
      setCapsError("Couldn’t save.");
    } finally {
      setCapsSaving(false);
    }
  }

  async function saveBudgets(event: FormEvent) {
    event.preventDefault();
    if (budgetSaving) return;
    const budgets: Record<string, number | null> = {};
    for (const item of budgetRows) {
      const parsed = parseBudget(fields[item.slug] ?? "");
      if (!parsed.ok) {
        setBudgetError(parsed.detail);
        setBudgetField(item.slug);
        document.getElementById(`budget-${item.slug}`)?.focus();
        return;
      }
      budgets[item.slug] = parsed.cents;
    }
    setBudgetSaving(true);
    setBudgetError("");
    try {
      const response = await fetch("/api/finance/budgets", {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          "idempotency-key": idempotency.current || (idempotency.current = crypto.randomUUID()),
        },
        body: JSON.stringify({ budgets }),
      });
      const body = (await response.json()) as { detail?: string; field?: string };
      if (!response.ok) {
        setBudgetError(body.detail || "Couldn’t save.");
        setBudgetField(body.field || "");
        if (body.field) document.getElementById(`budget-${body.field}`)?.focus();
        return;
      }
      idempotency.current = "";
      setBudgetsOpen(false);
      await load();
      setDrillTick((value) => value + 1);
    } catch {
      setBudgetError("Couldn’t save.");
    } finally {
      setBudgetSaving(false);
    }
  }

  const budgetForm = (
    <form id="budget-form" onSubmit={saveBudgets}>
      <p className="text-meta text-muted">Estimates come from the weekly cap. Saving them is the monthly plan.</p>
      {budgetError ? <p className="mt-3 text-body text-warn">{budgetError}</p> : null}
      <div className="mt-4 space-y-3">
        {budgetRows.map((item) => (
          <label key={item.slug} className="block" htmlFor={`budget-${item.slug}`}>
            <span className="text-meta text-muted">{item.name}{item.estimate ? " · estimate" : ""}</span>
            <input
              id={`budget-${item.slug}`}
              inputMode="decimal"
              enterKeyHint="done"
              value={fields[item.slug] ?? ""}
              aria-invalid={budgetField === item.slug}
              data-autofocus={overlayOn && item.slug === cat ? "true" : undefined}
              className="mt-1 h-11 w-full rounded-xl border border-line bg-page px-3 text-base outline-none focus:border-2 focus:border-ink"
              onChange={(event) => {
                setFields((current) => ({ ...current, [item.slug]: event.target.value }));
                setBudgetField("");
              }}
            />
          </label>
        ))}
      </div>
    </form>
  );

  const categoryBody = budgetsOpen && period === "month" ? (
    <div className="px-5 py-4">{budgetForm}</div>
  ) : openPanelTxn && drill ? (
    <div className="px-5 py-4" data-txn-detail="true">
      <p className={`text-title font-medium tabular-nums ${openPanelTxn.amountCents > 0 ? "text-gain" : ""}`}>{signed(openPanelTxn.amountCents)}</p>
      <p className="mt-1 text-meta text-muted">{openPanelTxn.meta}</p>
      <dl className="mt-4 rounded-[20px] border border-line px-4 py-2">
        {[
          ["Category", drill.name],
          ["Date", rowWhen(openPanelTxn.meta)],
        ].map(([label, value]) => (
          <div key={label} className="flex items-center justify-between gap-3 py-3">
            <dt className="text-body text-muted">{label}</dt>
            <dd className="text-body font-medium">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  ) : cat ? (
    <div className="px-5 py-4" data-category-detail="true">
      {!metaSource ? <p className="text-body text-muted">{drillMessage || "Loading…"}</p> : <p data-item-meta="true" className="text-body">{budgetMeta(metaSource)}</p>}
      {drill && drill.rows.length === 0 ? <p className="mt-4 text-body text-muted" data-state="empty">No transactions.</p> : null}
      {drill && drill.rows.length > 0 ? (
        <ul className="mt-4">
          {drill.rows.map((row) => (
            <li key={row.id}>
              <button type="button" onClick={() => setPanelTxn(row.id)} className="flex min-h-11 w-full items-center gap-3 py-2.5 text-left">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body font-medium">{row.payee}</span>
                  <span className="block text-meta text-muted">{rowWhen(row.meta)}{row.excluded ? " · Excluded" : ""}</span>
                </span>
                <span className={`shrink-0 text-body font-medium ${row.amountCents > 0 ? "text-gain" : ""}`}>{signed(row.amountCents)}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {panelOffline ? (
        <p role="status" data-state="offline" className="mt-4 rounded-2xl bg-table-header px-4 py-3 text-left text-body text-ink dark:bg-white/10">
          You are offline.
        </p>
      ) : null}
    </div>
  ) : null;

  const categoryPanel = (panelWide: boolean) => (
    <OverlayPanel
      wide={panelWide}
      depth={openPanelTxn || budgetsOpen ? 1 : 0}
      title={budgetsOpen ? "Monthly budgets" : openPanelTxn ? openPanelTxn.payee : categoryTitle}
      onClose={() => {
        setPanelTxn("");
        closeBudgets();
        if (cat) go((next) => next.delete("cat"));
      }}
      onBack={openPanelTxn ? () => setPanelTxn("") : budgetsOpen && cat ? closeBudgets : undefined}
      form={budgetsOpen}
      nested={Boolean(openPanelTxn)}
      slim={budgetsOpen}
      sheet={budgetsOpen}
      action={budgetsOpen ? (
        <button type="submit" form="budget-form" disabled={budgetSaving || panelOffline} className="inline-flex h-11 min-w-11 items-center justify-center bg-transparent p-0 disabled:opacity-50">
          <span className="inline-flex h-8 items-center justify-center rounded-xl bg-brand px-3.5 text-body font-medium text-on-brand">{budgetSaving ? "Saving…" : "Save"}</span>
        </button>
      ) : period === "month" && cat && !openPanelTxn ? (
        <button type="button" disabled={panelOffline} onClick={() => openBudgets(true)} className={`inline-flex h-11 items-center px-2 text-body font-medium ${panelOffline ? "text-muted opacity-50" : "text-ink"}`}>
          Edit
        </button>
      ) : null}
    >
      {categoryBody}
    </OverlayPanel>
  );

  const comparePanel = (panelWide: boolean) => (
    <OverlayPanel wide={panelWide} title="Compare" onClose={() => setCompareOpen(false)}>
      <FinanceCompare key={period} period={period} startAnchor={period === "week" && isRealYmd(weekParam) ? weekStart(weekParam) : ""} asOf={asOf} />
    </OverlayPanel>
  );
  const comparing = overlayOn && compareOpen && !selectedId && !bucketsOpen && !capsOpen && !cat && !budgetsOpen;

  const detail = selected ? (
    <>
      <p className={`text-title font-medium tabular-nums ${selected.amountCents > 0 ? "text-gain" : "text-ink"}`}>{txnMoney(selected.amountCents)}</p>
      <dl className="card mt-4 divide-y divide-line">
        <div className="flex min-h-11 items-center justify-between gap-4 px-4">
          <dt className="text-muted">Date</dt>
          <dd className="font-medium">{dayText(selected.date)}</dd>
        </div>
        <div className="flex min-h-11 items-center justify-between gap-4 px-4">
          <dt className="text-muted">Category</dt>
          <dd className="flex items-center gap-2 font-medium">
            <CategoryMark category={selected.uncategorized ? "uncategorized" : selected.category} type={selected.type} />
            {categoryName(selected.category)}
          </dd>
        </div>
        {selected.accountMask && /^\d{4}$/.test(selected.accountMask) ? (
          <div className="flex min-h-11 items-center justify-between gap-4 px-4">
            <dt className="text-muted">Account</dt>
            <dd className="font-medium tabular-nums">•••• {selected.accountMask}</dd>
          </div>
        ) : null}
        {selected.tags && selected.tags.length ? (
          <div className="flex min-h-11 items-center justify-between gap-4 px-4 py-2" data-txn-tags>
            <dt className="shrink-0 text-muted">Tags</dt>
            <dd className="flex min-w-0 flex-wrap justify-end gap-1.5">
              {selected.tags.map((tag) => (
                <span key={tag} className="max-w-full truncate rounded-full border border-line px-2.5 py-0.5 text-meta font-medium">
                  {tag}
                </span>
              ))}
            </dd>
          </div>
        ) : null}
        {selected.note ? (
          <div className="px-4 py-3" data-txn-note>
            <dt className="text-muted">Note</dt>
            <dd className="mt-1 whitespace-pre-wrap break-words font-medium">{selected.note}</dd>
          </div>
        ) : null}
      </dl>
    </>
  ) : (
    <p className="text-body text-ink">That transaction is not here.</p>
  );

  const editForm = selected ? (
    <form id="spending-form" data-edit="open" onSubmit={save} className="space-y-3">
      <p data-edit-context className="truncate text-meta text-muted">
        {selected.payee} · {txnMoney(selected.amountCents)}
      </p>
      <label className="block" htmlFor="txn-name">
        <span className="text-meta text-muted">Name</span>
        <input
          id="txn-name"
          value={draftPayee}
          maxLength={80}
          enterKeyHint="done"
          autoComplete="off"
          className={FIELD}
          onChange={(event) => {
            setDraftPayee(event.target.value);
            setError("");
          }}
        />
      </label>
      <button
        type="button"
        data-autofocus
        aria-pressed={transfer}
        className={`min-h-11 min-w-11 rounded-full px-3 text-body ${transfer ? "bg-ink text-page" : "border border-line text-ink"}`}
        onClick={() => setTransfer((value) => !value)}
      >
        Transfer
      </button>
      {transfer ? null : (
        <div className="flex flex-col">
          {categoryChoices.map((item) => {
            const pressed = draftCategory === item.slug;
            return (
              <button
                key={item.slug}
                type="button"
                aria-pressed={pressed}
                aria-label={`Category ${item.name}`}
                className={`flex min-h-11 w-full items-center gap-3 rounded-xl px-2 text-left text-body font-medium text-ink ${pressed ? "row-selected" : ""}`}
                onClick={() => {
                  setTransfer(false);
                  setDraftCategory(item.slug);
                }}
              >
                <CategoryMark category={item.slug} />
                {item.name}
              </button>
            );
          })}
          <button
            type="button"
            aria-pressed={!draftCategory}
            aria-label="Category Uncategorized"
            className={`flex min-h-11 w-full items-center gap-3 rounded-xl px-2 text-left text-body font-medium text-ink ${!draftCategory ? "row-selected" : ""}`}
            onClick={() => {
              setTransfer(false);
              setDraftCategory("");
            }}
          >
            <CategoryMark category="uncategorized" />
            Uncategorized
          </button>
        </div>
      )}
      <label className="block" htmlFor="txn-tags">
        <span className="text-meta text-muted">Tags</span>
        <input
          id="txn-tags"
          value={draftTags}
          placeholder="Separate with commas"
          enterKeyHint="done"
          autoComplete="off"
          autoCapitalize="none"
          className={FIELD}
          onChange={(event) => {
            setDraftTags(event.target.value);
            setError("");
          }}
        />
      </label>
      <label className="block" htmlFor="txn-note">
        <span className="text-meta text-muted">Note</span>
        <textarea
          id="txn-note"
          value={draftNote}
          rows={3}
          maxLength={500}
          className="mt-1 w-full min-w-0 resize-y rounded-xl border border-line bg-page px-3 py-2.5 text-base outline-none focus:border-2 focus:border-ink"
          onChange={(event) => {
            setDraftNote(event.target.value);
            setError("");
          }}
        />
      </label>
      {error ? (
        <p role="alert" className="text-body text-warn">
          {error}
        </p>
      ) : null}
    </form>
  ) : null;

  const panelBody = (
    <div className="px-5 py-4 text-left text-body text-ink" data-txn-detail="true">
      {overlayHold === "error" ? (
        <p role="alert" className="text-body text-ink">Couldn’t load that transaction.</p>
      ) : editing ? (
        editForm
      ) : (
        detail
      )}
      {panelOffline ? (
        <p role="status" data-state="offline" className="mt-4 rounded-2xl bg-table-header px-4 py-3 text-left text-body text-ink dark:bg-white/10">
          You are offline.
        </p>
      ) : null}
    </div>
  );

  const panel = (panelWide: boolean) =>
    selectedId ? (
      <OverlayPanel
        wide={panelWide}
        title={editing ? "Edit transaction" : selected?.payee || "Transaction"}
        onClose={() => {
          setEditing(false);
          setError("");
          go((next) => next.delete("txn"));
        }}
        onBack={editing ? closeEdit : undefined}
        form={editing}
        slim={editing}
        sheet={editing}
        action={
          editing ? (
            <button type="submit" form="spending-form" disabled={!canSave} className="inline-flex h-11 min-w-11 items-center justify-center bg-transparent p-0 disabled:opacity-50">
              <span className="inline-flex h-8 items-center justify-center rounded-xl bg-brand px-3.5 text-body font-medium text-on-brand">Save</span>
            </button>
          ) : selected ? (
            <button type="button" disabled={panelOffline} onClick={openEdit} className={`inline-flex h-11 items-center px-2 text-body font-medium ${panelOffline ? "text-muted opacity-50" : "text-finance-primary"}`}>
              Edit
            </button>
          ) : null
        }
      >
        {panelBody}
      </OverlayPanel>
    ) : null;

  const removeTarget = buckets.find((item) => item.slug === removeSlug) || null;
  const hiddenLabel = hiddenBucketsLabel(buckets.filter((item) => item.hidden).length);
  const bucketTitle = bucketMode === "add" ? "Add bucket" : bucketMode === "rename" ? "Rename" : "Buckets";
  const bucketPanel = (panelWide: boolean) => (
    <OverlayPanel
      wide={panelWide}
      title={bucketTitle}
      onClose={closeBuckets}
      onBack={bucketMode === "list" ? undefined : () => { setBucketMode("list"); setBucketError(""); }}
      form={bucketMode !== "list"}
      slim={bucketMode !== "list"}
      sheet={bucketMode !== "list"}
      confirming={Boolean(removeSlug)}
      action={
        bucketMode === "list" ? (
          <button type="button" onClick={() => { setBucketMode("add"); setBucketName(""); setBucketError(""); }} className="inline-flex h-11 items-center px-2 text-body font-medium text-finance-primary">
            Add
          </button>
        ) : (
          <button type="submit" form="bucket-form" disabled={bucketSaving || panelOffline || !bucketName.trim()} className="inline-flex h-11 min-w-11 items-center justify-center bg-transparent p-0 disabled:opacity-50">
            <span className="inline-flex h-8 items-center justify-center rounded-xl bg-brand px-3.5 text-body font-medium text-on-brand">{bucketSaving ? "Saving…" : "Save"}</span>
          </button>
        )
      }
    >
      <div className="min-w-0 px-5 py-4" data-buckets={bucketMode}>
        {bucketError ? <p role="alert" className="mb-3 text-body text-warn">{bucketError}</p> : null}
        {bucketMode === "list" ? (
          <ul>
            {buckets.map((item) => (
              <li key={item.slug} data-bucket={item.slug} data-hidden={item.hidden ? "true" : "false"} className="border-b border-line py-2">
                <div className="flex min-h-11 items-center justify-between gap-3">
                  <span className="min-w-0 truncate text-body font-medium">{item.name}</span>
                  {item.hidden ? <span className="shrink-0 text-meta text-muted">Hidden</span> : null}
                </div>
                <div className="flex flex-wrap gap-1">
                  <button type="button" data-bucket-action="hide" aria-busy={hiding.has(item.slug) || undefined} disabled={hiding.has(item.slug) || panelOffline} className="inline-flex h-11 min-w-11 items-center px-2 text-body text-ink disabled:opacity-50" onClick={() => void setHidden(item.slug, !item.hidden)}>
                    {item.hidden ? "Show" : "Hide"}
                  </button>
                  <button type="button" data-bucket-action="rename" className="inline-flex h-11 min-w-11 items-center px-2 text-body text-ink" onClick={() => { setBucketSlug(item.slug); setBucketName(item.name); setBucketError(""); setBucketMode("rename"); }}>
                    Rename
                  </button>
                  <button type="button" data-bucket-action="remove" className="inline-flex h-11 min-w-11 items-center px-2 text-body text-ink" onClick={() => { setRemoveSlug(item.slug); setBucketError(""); }}>
                    Remove
                  </button>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <form id="bucket-form" onSubmit={saveBucket}>
            <label className="block" htmlFor="bucket-name">
              <span className="text-meta text-muted">Name</span>
              <input
                id="bucket-name"
                value={bucketName}
                inputMode="text"
                enterKeyHint="done"
                autoComplete="off"
                autoCapitalize="words"
                data-autofocus="true"
                className="mt-1 h-11 w-full min-w-0 rounded-xl border border-line bg-page px-3 text-base outline-none focus:border-2 focus:border-ink"
                onChange={(event) => {
                  setBucketName(event.target.value);
                  setBucketError("");
                }}
              />
            </label>
          </form>
        )}
        {panelOffline ? (
          <p role="status" data-state="offline" className="mt-4 rounded-2xl bg-table-header px-4 py-3 text-left text-body text-ink dark:bg-white/10">
            You are offline.
          </p>
        ) : null}
      </div>
    </OverlayPanel>
  );

  const capsPanel = (panelWide: boolean) => (
    <OverlayPanel
      wide={panelWide}
      title="Weekly caps"
      onClose={closeCaps}
      form
      slim
      sheet
      action={
        caps.count ? (
          <button type="submit" form="caps-form" disabled={capsSaving || panelOffline} className="inline-flex h-11 min-w-11 items-center justify-center bg-transparent p-0 disabled:opacity-50">
            <span className="inline-flex h-8 items-center justify-center rounded-xl bg-brand px-3.5 text-body font-medium text-on-brand">{capsSaving ? "Saving…" : "Save"}</span>
          </button>
        ) : null
      }
    >
      <div className="min-w-0 px-5 py-4" data-caps="sheet">
        {caps.count ? (
          <form id="caps-form" onSubmit={saveCaps}>
            <section data-caps-total={caps.totalCents} data-caps-shown={caps.shownCents} data-caps-draft={capsLine.draftCents}>
              <p className="text-meta text-muted">Each week</p>
              <p className="mt-1 text-title font-medium tabular-nums">{money(caps.totalCents)}</p>
              <p className="mt-1 text-meta" data-caps-line={capsLine.tone} style={capsLine.tone === "over" ? { color: "var(--chart-negative)" } : undefined}>
                <span className={capsLine.tone === "over" ? "" : "text-muted"}>{capsLine.text}</span>
              </p>
            </section>
            {capsError ? <p role="alert" className="mt-3 text-body text-warn">{capsError}</p> : null}
            <ul className="mt-4 border-t border-line">
              {caps.rows.map((bucket) => (
                <li key={bucket.slug} className="border-b border-line" data-cap={bucket.slug}>
                  <label className="flex min-h-[56px] items-center gap-3 py-2" htmlFor={`cap-${bucket.slug}`}>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-body text-ink">{bucket.name}</span>
                      {bucket.hidden ? <span className="block text-meta text-muted">Hidden</span> : null}
                    </span>
                    <span className="relative w-28 shrink-0">
                      <span aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-base text-muted">$</span>
                      <input
                        id={`cap-${bucket.slug}`}
                        inputMode="decimal"
                        enterKeyHint="done"
                        autoComplete="off"
                        placeholder="0"
                        value={capFields[bucket.slug] ?? ""}
                        disabled={panelOffline}
                        aria-invalid={capsField === bucket.slug}
                        className="h-11 w-full min-w-0 rounded-xl border border-line bg-page pl-6 pr-3 text-right text-base tabular-nums outline-none focus:border-2 focus:border-ink aria-[invalid=true]:border-warn"
                        onChange={(event) => {
                          setCapFields((current) => ({ ...current, [bucket.slug]: event.target.value }));
                          setCapsField("");
                          setCapsError("");
                        }}
                      />
                    </span>
                  </label>
                </li>
              ))}
            </ul>
            <p className="mt-3 text-meta text-muted">The total stays {money(caps.totalCents)}. To cap a new bucket, move money into it from another.</p>
          </form>
        ) : (
          <p className="py-10 text-center text-body text-muted" data-state="empty">No buckets have a weekly cap.</p>
        )}
        {panelOffline ? (
          <p role="status" data-state="offline" className="mt-4 rounded-2xl bg-table-header px-4 py-3 text-left text-body text-ink dark:bg-white/10">
            You are offline.
          </p>
        ) : null}
      </div>
    </OverlayPanel>
  );

  // Week arrows work from the week in the URL, not the last week that loaded, so they never go dead mid-step.
  const thisWeek = snapshot?.thisWeek || (snapshot?.nextWeek === null && snapshot?.weekStart ? snapshot.weekStart : "");
  const urlWeek = isRealYmd(weekParam) ? weekStart(weekParam) : "";
  const shownWeek = urlWeek && thisWeek && urlWeek < thisWeek ? urlWeek : thisWeek;
  const previousWeek = shownWeek ? addDays(shownWeek, -7) : "";
  const nextWeek = shownWeek && thisWeek && shownWeek < thisWeek ? addDays(shownWeek, 7) : "";
  const weekFailed = period === "week" && failed && !offline;
  // After a Week/Month switch the old period stays up, dimmed, until the new one lands (as a week step does).
  const periodPending = Boolean(snapshot?.period) && snapshot?.period !== period;
  const weekPending = period === "week" && !weekFailed && ((Boolean(shownWeek) && snapshot?.weekStart !== shownWeek) || periodPending);
  const viewPending = weekPending || periodPending;
  const weekRange = (start: string) => (!start ? snapshot?.label || "" : start === thisWeek ? "This week" : weekLabel(start, thisWeek));
  function stepWeek(target: string) {
    setFailed(false);
    go((next) => {
      next.set("week", target);
      next.delete("cat");
      next.delete("txn");
    });
  }

  const split = weekSplit(snapshot);
  const weekHasCaps = split.capsCents > 0;
  const headSpent = period === "week" && weekHasCaps ? split.cappedSpentCents : spent;
  const headOf = period === "week" ? (weekHasCaps ? `of ${money(split.capsCents)} caps` : "") : planOn && month?.planCents != null ? `of ${money(month.planCents)} ${month.saved ? "plan" : "estimate"}` : "";
  const headPercent = period === "week" ? (weekHasCaps ? Math.round((split.cappedSpentCents / split.capsCents) * 100) : null) : planOn && month?.percent != null ? month.percent : null;
  const headOver = headPercent != null && headPercent > 100;
  const headNote =
    period === "week"
      ? weekHasCaps ? weekTotalLine(split) : ""
      : [headPercent != null ? `${headPercent}% used` : "", snapshot?.aside || ""].filter(Boolean).join(" · ");
  // FR: one plain line under the headline that turns its figures into a verdict (lib/verdicts.mjs).
  const verdict = (
    period === "week"
      ? weekHasCaps
        ? weekVerdict({ capsCents: split.capsCents, cappedSpentCents: split.cappedSpentCents, weekStart: snapshot?.weekStart || "", today: snapshot?.today || screenToday(asOf) })
        : null
      : month
        ? monthVerdict({ ...month, spentCents: spent }, planOn)
        : null
  ) as { tone: "plain" | "warn" | "gain"; text: string } | null;
  const weekPast = period === "week" && Boolean(snapshot?.weekStart && thisWeek && snapshot.weekStart < thisWeek);
  const txnQuery = new URLSearchParams();
  if (asOf) txnQuery.set("asOf", asOf);
  if (snapshot?.weekStart) txnQuery.set("week", snapshot.weekStart);
  const transactionsHref = `/finance/transactions?${txnQuery.toString()}`;

  const bucketRow = (item: CategoryRow) => {
    const bar = categoryBar(item, spent);
    const capped = Boolean(item.capCents);
    const note =
      item.percent != null
        ? `${item.percent}% · ${item.status}`
        : item.slug === "uncategorized"
          ? "Not in a bucket yet"
          : period === "week"
            ? "No cap"
            : item.status || "";
    const selectedRow = item.slug === cat;
    return (
      <li key={item.slug} data-bucket-row={item.slug} className="border-b border-line">
        <Link
          data-selected={selectedRow ? "true" : undefined}
          href={hrefFor(search, (next) => { next.set("cat", item.slug); next.set("period", period); next.delete("txn"); })}
          className={`flex min-h-[64px] items-center gap-3 py-3 text-ink hover:text-ink focus:text-ink ${selectedRow ? "row-selected -mx-3 rounded-xl px-3" : ""}`}
        >
          <span className="min-w-0 flex-1">
            <span className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 truncate text-body text-ink">{item.name}</span>
              <span className="shrink-0 text-right text-body font-medium tabular-nums">
                {money(item.spentCents)}
                {capped ? <span className="font-normal text-muted"> of {money(item.capCents || 0)}{item.estimate ? " est." : ""}</span> : null}
              </span>
            </span>
            <span className="mt-2 block h-1 overflow-hidden rounded-full bg-line">
              <span data-bar={bar.mode} data-over={bar.over ? "true" : "false"} className="block h-full rounded-full" style={{ width: `${bar.width}%`, background: bar.color }} />
            </span>
            {note ? (
              <span className={`mt-1.5 block text-meta ${bar.over ? "" : "text-muted"}`} data-row-meta={bar.over ? "over" : "under"} style={bar.over ? { color: "var(--chart-negative)" } : undefined}>
                {note}
              </span>
            ) : null}
          </span>
          <Icon name="chevron" size={16} className="shrink-0 text-inactive" />
        </Link>
      </li>
    );
  };

  const compareRow = overlayOn ? (
    <li className="border-b border-line">
      <button type="button" data-open-compare="true" className="flex min-h-[64px] w-full items-center gap-3 py-3 text-left text-ink transition-opacity duration-base ease-fade disabled:opacity-40" disabled={!snapshot || bones || panelOffline} onClick={() => setCompareOpen(true)}>
        <span className="min-w-0 flex-1">
          <span className="block text-body text-ink">Compare</span>
          <span className="mt-0.5 block text-meta text-muted">{period === "week" ? "This week against the one before" : "This month against earlier months"}</span>
        </span>
        <Icon name="chevron" size={16} className="shrink-0 text-inactive" />
      </button>
    </li>
  ) : null;
  const manageRow = (
    <li className="border-b border-line">
      <button type="button" data-open-buckets="true" aria-label="Manage buckets" className="flex min-h-[64px] w-full items-center gap-3 py-3 text-left text-ink transition-opacity duration-base ease-fade disabled:opacity-40" disabled={!snapshot || bones || panelOffline} onClick={openBuckets}>
        <span className="min-w-0 flex-1">
          <span className="block text-body text-ink">Buckets</span>
          <span className="mt-0.5 block text-meta text-muted">Add, rename, hide, or remove</span>
        </span>
        <span className="shrink-0 text-body font-medium text-accent">Manage</span>
        <Icon name="chevron" size={16} className="shrink-0 text-inactive" />
      </button>
    </li>
  );

  return (
    <main className="finance-type relative mx-auto w-full min-w-0 max-w-[1080px] text-ink" data-ready={snapshot && !bones ? "true" : undefined} data-spending={rows.length ? "list" : snapshot ? "empty" : "loading"} data-plan={planOn ? (month?.saved ? "plan" : "estimate") : "none"} data-layout={wide ? "panel" : "sheet"} data-period={period}>
      <header className="flex items-end justify-between gap-3 px-5 pt-2 lg:max-w-[600px]">
        <div className="min-w-0">
          <p className="text-meta text-muted"><Wordmark /></p>
          <h1 className="text-title font-medium">Finance</h1>
        </div>
        {period === "month" ? (
          <button type="button" className="mb-1 inline-flex min-h-11 shrink-0 items-center text-body font-medium text-accent transition-opacity duration-base ease-fade disabled:opacity-40" disabled={!snapshot || bones || panelOffline} onClick={() => openBudgets()}>
            Edit budgets
          </button>
        ) : (
          <button type="button" data-open-caps="true" className="mb-1 inline-flex min-h-11 shrink-0 items-center text-body font-medium text-accent transition-opacity duration-base ease-fade disabled:opacity-40" disabled={!snapshot || bones || panelOffline} onClick={openCaps}>
            Edit caps
          </button>
        )}
      </header>
      <div className="mt-3">
        <FinanceTabs />
      </div>
      <div className={wide && overlayOn && (selectedId || cat || budgetsOpen || bucketsOpen || comparing || (capsOpen && showBody)) ? "flex min-w-0 items-start gap-6" : "min-w-0"}>
        <div className="min-w-0 flex-1 pb-10 lg:max-w-[600px]">
          <div data-period-track="true" className="mx-5 mt-4 grid h-11 grid-cols-2 rounded-full border border-line bg-surface p-1" role="group" aria-label="Budget period">
            {(["week", "month"] as const).map((item) => (
              <button key={item} type="button" data-period-option={item} aria-pressed={period === item} className={`rounded-full text-body font-medium ${period === item ? "bg-ink text-page" : "text-ink"}`} onClick={() => go((next) => { next.set("period", item); next.delete("edit"); })}>
                {item === "week" ? "Week" : "Month"}
              </button>
            ))}
          </div>
          {skeletonOn && refreshing && snapshot ? <RefreshBar /> : null}
          {offline ? (
            <p role="status" data-state="offline" className="mx-5 mt-3 rounded-2xl bg-table-header px-4 py-3 text-left text-body text-ink dark:bg-white/10">
              You are offline.
            </p>
          ) : null}
          {bones ? <SpendingSkeleton period={period} /> : null}
          {showError ? <LoadError onRetry={retry} /> : null}
          {showEmptyHold ? <p className="px-5 py-16 text-center text-body" data-state="empty">No spending this month.</p> : null}
          {showBody ? (
            <div className="reveal px-5" data-reveal="spending">
              <div
                data-week={period === "week" ? (weekFailed ? "" : snapshot?.weekStart || "") : undefined}
                data-week-wanted={period === "week" ? shownWeek : undefined}
                aria-busy={viewPending || undefined}
              >
              {period === "week" ? (
                <div className="mt-3 flex items-center justify-between gap-2 -mx-3" data-week-nav="true">
                  <button type="button" aria-label="Previous week" disabled={!previousWeek} className="grid h-11 w-11 shrink-0 place-items-center disabled:opacity-40" onClick={() => previousWeek && stepWeek(previousWeek)}>
                    <Icon name="back" size={18} />
                  </button>
                  <div className="min-w-0 text-center">
                    <h2 className="text-body font-medium">{weekFailed || weekPending ? weekRange(shownWeek) : snapshot?.label}</h2>
                    {!weekFailed && !weekPending && snapshot?.aside ? <p className="text-meta text-muted">{snapshot.aside}</p> : null}
                  </div>
                  <button type="button" aria-label={nextWeek ? "Next week" : "Next week, unavailable"} disabled={!nextWeek} className="grid h-11 w-11 shrink-0 place-items-center disabled:opacity-40" onClick={() => nextWeek && stepWeek(nextWeek)}>
                    <Icon name="chevron" size={18} />
                  </button>
                </div>
              ) : null}
              {weekFailed ? (
                <LoadError onRetry={retry} />
              ) : (
                <div className={viewPending ? "opacity-50" : undefined}>
                  <section
                    className={period === "week" ? "pt-3" : "pt-6"}
                    data-headline-spending={period}
                    data-month-spent={period === "month" ? spent : undefined}
                    data-week-total={period === "week" ? split.totalCents : undefined}
                    data-week-capped={period === "week" ? split.cappedSpentCents : undefined}
                    data-week-caps={period === "week" ? split.capsCents : undefined}
                  >
                    <p className="text-meta text-muted">
                      {period === "week" ? (weekHasCaps ? "Spent against caps" : "Spent this week") : `Spent this month${month?.label ? ` · ${month.label}` : ""}`}
                    </p>
                    <p className="mt-2 leading-none tabular-nums text-ink">
                      <span className="text-ui-40 font-normal tracking-tight">{money(headSpent)}</span>
                      {headOf ? <span className="text-body text-muted"> {headOf}</span> : null}
                    </p>
                    {headPercent != null ? (
                      <span className="mt-3 block h-1 overflow-hidden rounded-full bg-line" data-head-bar={headOver ? "over" : "under"}>
                        <span className="block h-full rounded-full" style={{ width: `${Math.min(100, Math.max(0, headPercent))}%`, background: headOver ? OVER_FILL : "var(--muted)" }} />
                      </span>
                    ) : null}
                    {headNote ? (
                      <p className="mt-2 text-meta text-muted" data-head-note="true">
                        {headNote}
                      </p>
                    ) : null}
                    {verdict ? (
                      <p className={`mt-1 text-meta ${VERDICT_TONE[verdict.tone]}`} data-verdict={verdict.tone}>
                        {verdict.text}
                      </p>
                    ) : null}
                    {period === "month" && hiddenLabel ? (
                      <button type="button" data-hidden-buckets={buckets.filter((item) => item.hidden).length} className="inline-flex min-h-11 items-center text-meta text-muted" onClick={openBuckets}>
                        {hiddenLabel}
                      </button>
                    ) : null}
                  </section>
                  {period === "week" ? (
                    <>
                      {split.capped.length ? (
                        <ul className="mt-5 border-t border-line" aria-label="Capped buckets" data-rows="capped">
                          {split.capped.map(bucketRow)}
                        </ul>
                      ) : null}
                      {split.outside.length ? (
                        <>
                          <h3 className="mt-6 flex items-baseline justify-between gap-3 text-meta text-muted">
                            <span>Outside caps</span>
                            <span className="tabular-nums">{money(split.outsideCents)}</span>
                          </h3>
                          <ul className="mt-1 border-t border-line" aria-label="Outside caps" data-rows="outside">
                            {split.outside.map(bucketRow)}
                          </ul>
                        </>
                      ) : null}
                      {!split.capped.length && !split.outside.length ? (
                        weekPast ? (
                          <p className="py-16 text-center text-body" data-state="empty">Nothing was spent that week.</p>
                        ) : (
                          <EmptySpending when="week" />
                        )
                      ) : null}
                      <ul className="mt-6 border-t border-line">
                        <li className="border-b border-line">
                          <Link href={transactionsHref} data-week-transactions="true" className="flex min-h-[64px] items-center gap-3 py-3 text-ink hover:text-ink focus:text-ink">
                            <span className="min-w-0 flex-1">
                              <span className="block text-body text-ink">Transactions</span>
                              <span className="mt-0.5 block text-meta text-muted">Every row for {snapshot?.label === "This week" ? "this week" : snapshot?.label}</span>
                            </span>
                            <Icon name="chevron" size={16} className="shrink-0 text-inactive" />
                          </Link>
                        </li>
                        {compareRow}
                        {manageRow}
                      </ul>
                    </>
                  ) : (
                    <>
                      {rows.length ? (
                        <ul className="mt-5 border-t border-line" aria-label="Buckets this month" data-rows="month">
                          {rows.map(bucketRow)}
                        </ul>
                      ) : (
                        <EmptySpending when="month" />
                      )}
                      <ul className={rows.length ? "" : "border-t border-line"}>{compareRow}{manageRow}</ul>
                      {rows.length ? (
                        <section className="mt-8" data-list-spent={listSpent}>
                          <h2 className="flex items-baseline justify-between gap-3 text-meta text-muted">
                            <span>Transactions</span>
                            <span className="tabular-nums">{txns.length}</span>
                          </h2>
                          {txns.length ? (
                            <ul className="mt-1 border-t border-line">
                              {txns.map((row) => (
                                <li key={row.id}>
                                  <button
                                    type="button"
                                    data-txn={row.id}
                                    aria-current={overlayOn && row.id === selectedId ? "true" : undefined}
                                    className={`flex min-h-11 w-full items-center gap-3 border-b border-line py-2.5 text-left text-ink hover:text-ink focus:text-ink ${overlayOn && row.id === selectedId ? "row-selected" : ""}`}
                                    onClick={() => go((next) => next.set("txn", row.id))}
                                  >
                                    <CategoryMark category={row.uncategorized ? "uncategorized" : row.category} type={row.type} />
                                    <span className="min-w-0 flex-1">
                                      <span className="block truncate text-body">{row.payee}</span>
                                      <span className="block text-meta text-muted">
                                        {row.meta}
                                        {row.corrected ? <span className="ml-1.5 text-meta font-medium text-accent">Corrected</span> : null}
                                        {row.uncategorized && !row.meta.includes("Uncategorized") ? <span className="ml-1.5 text-meta">· Uncategorized</span> : null}
                                        {row.excluded ? <span className="ml-1.5 text-meta">· Excluded</span> : null}
                                      </span>
                                    </span>
                                    <span className={`shrink-0 text-body font-medium tabular-nums ${row.amountCents > 0 ? "text-gain" : ""}`}>{txnMoney(row.amountCents)}</span>
                                  </button>
                                </li>
                              ))}
                            </ul>
                          ) : (
                            <p className="py-16 text-center text-body" data-state="empty">No transactions this month.</p>
                          )}
                        </section>
                      ) : null}
                    </>
                  )}
                </div>
              )}
              </div>
            </div>
          ) : null}
        </div>
        {overlayOn && wide && selectedId ? panel(true) : null}
        {overlayOn && wide && !selectedId && bucketsOpen ? bucketPanel(true) : null}
        {overlayOn && wide && !selectedId && !bucketsOpen && capsOpen && showBody ? capsPanel(true) : null}
        {overlayOn && wide && !selectedId && !bucketsOpen && !capsOpen && (cat || budgetsOpen) ? categoryPanel(true) : null}
        {wide && comparing ? comparePanel(true) : null}
      </div>
      {overlayOn && !wide && selectedId ? panel(false) : null}
      {overlayOn && !wide && !selectedId && bucketsOpen ? bucketPanel(false) : null}
      {overlayOn && !wide && !selectedId && !bucketsOpen && capsOpen && showBody ? capsPanel(false) : null}
      {overlayOn && !wide && !selectedId && !bucketsOpen && !capsOpen && (cat || budgetsOpen) ? categoryPanel(false) : null}
      {!wide && comparing ? comparePanel(false) : null}
      {removeSlug ? (
        <div ref={confirmRef} data-remove-dialog="true">
          <ConfirmDialog
            title="Remove"
            detail={removeBucketDetail(removeTarget?.name || "This bucket", removeTarget?.movedCents || 0)}
            error={bucketError}
            confirmLabel={bucketSaving ? "Removing…" : "Remove"}
            confirmDisabled={bucketSaving || panelOffline}
            confirmClassName="order-2 inline-flex h-11 min-w-11 flex-1 items-center justify-center rounded-xl bg-warn text-body font-medium text-on-warn disabled:opacity-50"
            onCancel={closeRemove}
            onConfirm={() => void confirmRemove()}
          />
        </div>
      ) : null}
    </main>
  );
}
