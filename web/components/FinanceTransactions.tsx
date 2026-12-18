"use client";

import { ExportCsv } from "./ExportCsv";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { cadence, billDay, nextAutopay } from "../lib/bills-view.mjs";
import { isRealYmd, money, weekStart } from "../lib/finance.mjs";
import { readOverlayHold } from "../lib/overlay-motion.mjs";
import { readSkeletonHold } from "../lib/skeleton-gate.mjs";
import { dayLabel, hasConflict, transactionsSummary, transactionsView, txnAmount, txnLine } from "../lib/transactions-view.mjs";
import { FactRow, FieldGroup } from "./FieldGroup";
import { FinanceTabs } from "./FinanceTabs";
import { Icon } from "./Icon";
import { useOverlayHolds, useSkeletonHolds, useSkeletons } from "./LivePages";
import { ConfirmDialog, OverlayPanel } from "./OverlayPanel";
import { Sheet } from "./Sheet";
import { useSkeletonPhase } from "./SkeletonHold";
import { LoadError, RefreshBar, TextLine, TransactionsSkeleton } from "./Skeleton";
import { Wordmark } from "./Brand";
import Link from "next/link";
import { historyHref } from "../lib/history-view.mjs";
import { searchActive, TransactionSearch } from "./TransactionSearch";
import { SortDeck, type Deck, type DeckRow } from "./SortDeck";
import { bucketFor, createDeck, keepCard, keepPatch, lastEntry, laterCard, pickBucket, undoEntry, undoRequests } from "../lib/sort-deck.mjs";

type LedgerValue = { amountCents: number; category: string | null; payee?: string };

type Row = {
  id: string;
  payee: string;
  amountCents: number;
  date: string;
  category: string | null;
  type: string;
  source: string;
  meta: string;
  corrected: boolean;
  uncategorized: boolean;
  original: LedgerValue | null;
  latest: LedgerValue | null;
  correction: LedgerValue | null;
  accountMask?: string;
  note?: string | null;
  tags?: string[];
  excluded?: boolean;
  reviewed?: boolean;
  /** Set on screen from Bills: how often the bill made from this row repeats ("Monthly"). */
  recurring?: string;
};

/** A bill as Bills lists it; txnId names the transaction it was made from (FN-8). */
type Bill = { id: string; name: string; dueDate: string; recurrence: string; txnId: string | null };
type PayFrom = { id: string; name: string };
type Recur = { name: string; amount: string; recurrence: string; dueDate: string; accountId: string };

const RECURRENCES: [string, string][] = [
  ["weekly", "Weekly"],
  ["monthly", "Monthly"],
  ["yearly", "Yearly"],
];

type Week = {
  weekStart: string;
  label: string;
  daysLeft: number | null;
  today: string;
  previousWeek: string;
  nextWeek: string | null;
  /** Slugs of hidden buckets, from the same read as the rows, so the figure never counts them. */
  hidden?: string[];
  rows: Row[];
};

type Bucket = { slug: string; name: string; hidden: boolean };

type Draft = { payee: string; amount: string; date: string; kind: string; category: string; tags: string; note: string; excluded: boolean };

// Fallback when the live bucket list can't load. The server still rejects a removed bucket.
const CATEGORIES: Bucket[] = [
  ["groceries", "Groceries"],
  ["dining-out", "Dining Out"],
  ["transport", "Gas & Transport"],
  ["utilities", "Bills & Utilities"],
  ["subscriptions", "Subscriptions"],
  ["shopping", "Shopping"],
  ["health-fitness", "Health & Fitness"],
  ["fun", "Fun"],
  ["school", "School"],
  ["other", "Other"],
].map(([slug, name]) => ({ slug, name, hidden: false }));

const KINDS: [string, string][] = [
  ["expense", "Expense"],
  ["income", "Income"],
  ["transfer", "Transfer"],
  ["refund", "Refund"],
];

const FIELD = "mt-1.5 min-h-11 w-full min-w-0 rounded-xl border border-line bg-page px-3 text-base text-ink outline-none focus:border-2 focus:border-ink";
const CHIP = "min-h-11 min-w-11 rounded-full px-3 text-meta";

const BLANK: Draft = { payee: "", amount: "", date: "", kind: "expense", category: "", tags: "", note: "", excluded: false };

function dollars(cents: number) {
  return (Math.abs(cents) / 100).toFixed(2);
}

function parseAmount(text: string) {
  const value = text.trim().replace(/^\$/, "");
  return /^\d+(\.\d{1,2})?$/.test(value) ? Math.round(Number(value) * 100) : 0;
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

function draftFrom(row: Row): Draft {
  return {
    payee: row.payee,
    amount: dollars(row.amountCents),
    date: row.date,
    kind: row.type,
    category: row.category || "",
    tags: (row.tags || []).join(", "),
    note: row.note || "",
    excluded: row.excluded === true,
  };
}

function spends(type: string) {
  return type === "expense" || type === "refund";
}

function hrefWith(search: URLSearchParams, patch: (next: URLSearchParams) => void) {
  const next = new URLSearchParams(search.toString());
  patch(next);
  const query = next.toString();
  return query ? `/finance/transactions?${query}` : "/finance/transactions";
}

export function FinanceTransactions() {
  const search = useSearchParams();
  const asOf = search.get("asOf") || "";
  const weekParam = search.get("week") || "";
  const selectedId = search.get("txn") || "";
  const searchQ = search.get("q") || "";
  const searchBucket = search.get("bucket") || "";
  const searchKind = search.get("kind") || "";
  const searching = searchActive(searchQ, searchBucket, searchKind);
  const review = search.get("review") === "1";
  const skeletonOn = useSkeletons();
  const holdsOn = useSkeletonHolds();
  const hold = readSkeletonHold(search, holdsOn);
  const overlayHold = readOverlayHold(search, useOverlayHolds());
  const [week, setWeek] = useState<Week | null>(null);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [buckets, setBuckets] = useState<Bucket[]>(CATEGORIES);
  const [wide, setWide] = useState(false);
  const [tone, setTone] = useState("");
  const [mode, setMode] = useState<"" | "add" | "edit" | "recur">("");
  // Bills, read for the Recurring line. null until read; a failed read hides Recurring (no control that can't work).
  const [bills, setBills] = useState<Bill[] | null>(null);
  const [payFrom, setPayFrom] = useState<PayFrom[]>([]);
  const [recur, setRecur] = useState<Recur>({ name: "", amount: "", recurrence: "monthly", dueDate: "", accountId: "" });
  const [stopping, setStopping] = useState(false);
  const [draft, setDraft] = useState<Draft>(BLANK);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState("");
  // FI + SD2: the review queue (newest first) and the sort deck made from it when Sort opens; whether a keep is saving.
  // `seq` numbers each queue load; a deck is dealt only from a load that started after Sort opened (`dealFrom`),
  // so closing and reopening never deals cards that were already kept. 0 means Sort is not open.
  const [queue, setQueue] = useState<{ rows: Row[]; count: number; today?: string; seq: number } | null>(null);
  const [queueFailed, setQueueFailed] = useState(false);
  const [deck, setDeck] = useState<Deck | null>(null);
  const [dealFrom, setDealFrom] = useState(0);
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewError, setReviewError] = useState("");
  const queueSeq = useRef(0);
  const wasReview = useRef<boolean | null>(null);
  const deckTouched = useRef(false);
  // Read by the deck's handlers so a quick second swipe or Undo sees the latest state, not a stale closure.
  const deckRef = useRef<Deck | null>(null);
  deckRef.current = deck;
  const reviewBusyRef = useRef(false);
  const idem = useRef("");
  const savingRef = useRef(false);
  const ticket = useRef(0);
  const opened = useRef(false);
  const offline = tone === "offline";
  const panelOffline = overlayHold === "offline" || offline;

  const pending = !week && !failed && hold !== "refresh" && hold !== "empty" && hold !== "error" && hold !== "skel";
  const { phase, refreshing, restart } = useSkeletonPhase(skeletonOn, hold, pending, Boolean(week) || hold === "refresh" || hold === "empty", failed && !week);
  const bones = skeletonOn && (hold === "skel" || phase === "skeleton");
  const showError = !offline && ((skeletonOn && hold === "error") || (failed && !week && !(skeletonOn && phase === "skeleton")));
  const showEmptyHold = skeletonOn && hold === "empty";

  const load = useCallback(async () => {
    const mine = ++ticket.current;
    const params = new URLSearchParams();
    if (asOf) params.set("asOf", asOf);
    if (weekParam) params.set("week", weekParam);
    const response = await fetch(`/api/finance/transactions${params.size ? `?${params.toString()}` : ""}`, { cache: "no-store" });
    if (!response.ok) throw new Error("transactions");
    const body = (await response.json()) as Week;
    if (mine !== ticket.current) return null;
    setWeek(body);
    setFailed(false);
    return body;
  }, [asOf, weekParam]);

  const loadQueue = useCallback(async () => {
    const mine = ++queueSeq.current;
    setQueueFailed(false);
    try {
      const response = await fetch(`/api/finance/transactions?review=1${asOf ? `&asOf=${encodeURIComponent(asOf)}` : ""}`, { cache: "no-store" });
      if (!response.ok) throw new Error("review");
      const body = (await response.json()) as { rows: Row[]; count: number; today?: string };
      if (mine !== queueSeq.current) return;
      setQueue({ rows: body.rows, count: body.count, today: body.today, seq: mine });
      setQueueFailed(false);
    } catch {
      if (mine === queueSeq.current) setQueueFailed(true);
    }
  }, [asOf]);

  useEffect(() => {
    void loadQueue();
  }, [loadQueue]);

  // SD2: opening Sort (the Sort button, a link, or browser Forward) asks for a fresh queue; closing it (Close, Done
  // or browser Back) drops the deck and reloads the queue, and the week when something was saved.
  useEffect(() => {
    const was = wasReview.current;
    wasReview.current = review;
    if (review && was !== true) {
      setDeck(null);
      setReviewError("");
      setDealFrom(queueSeq.current + 1);
      void loadQueue();
    } else if (!review && was === true) {
      setDeck(null);
      setDealFrom(0);
      setReviewError("");
      void loadQueue();
      if (deckTouched.current) void load().catch(() => null);
      deckTouched.current = false;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [review]);

  // The deck is dealt once per opening, from that opening's queue; the clock starts with the first card.
  useEffect(() => {
    if (review && dealFrom && queue && queue.seq >= dealFrom && !deck) setDeck(createDeck(queue.rows, Date.now()) as Deck);
  }, [review, dealFrom, queue, deck]);

  const loadBuckets = useCallback(async () => {
    try {
      const response = await fetch(`/api/finance/buckets${asOf ? `?asOf=${encodeURIComponent(asOf)}` : ""}`, { cache: "no-store" });
      if (!response.ok) return;
      const body = (await response.json()) as { buckets?: { slug: string; name: string; hidden?: boolean }[] };
      const list = Array.isArray(body.buckets) ? body.buckets.map((item) => ({ slug: item.slug, name: item.name, hidden: item.hidden === true })) : [];
      if (list.length) setBuckets(list);
    } catch {
      // The fixed list stays; the server still checks the bucket on save.
    }
  }, [asOf]);

  useEffect(() => {
    void loadBuckets();
  }, [loadBuckets]);

  const loadBills = useCallback(async () => {
    try {
      const response = await fetch(`/api/finance/bills${asOf ? `?asOf=${encodeURIComponent(asOf)}` : ""}`, { cache: "no-store" });
      if (!response.ok) return;
      const body = (await response.json()) as { bills?: Bill[]; accounts?: PayFrom[] };
      setBills(Array.isArray(body.bills) ? body.bills : []);
      setPayFrom(Array.isArray(body.accounts) ? body.accounts : []);
    } catch {
      // Recurring stays hidden; the rest of the screen is unaffected.
    }
  }, [asOf]);

  useEffect(() => {
    void loadBills();
  }, [loadBills]);

  useEffect(() => {
    if (skeletonOn && (hold === "skel" || hold === "error")) return;
    let gone = false;
    setFailed(false);
    void load().catch(() => {
      if (gone) return;
      if (typeof navigator !== "undefined" && navigator.onLine === false) setTone("offline");
      setFailed(true);
    });
    return () => {
      gone = true;
    };
  }, [load, revision, skeletonOn, hold]);

  useEffect(() => {
    const media = window.matchMedia("(min-width: 1024px)");
    const apply = () => setWide(media.matches);
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, []);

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

  const billFor = new Map((bills || []).filter((bill) => bill.txnId).map((bill) => [bill.txnId as string, bill]));
  const rows = (week?.rows || []).map((row) => {
    const bill = billFor.get(row.id);
    return bill ? { ...row, recurring: cadence(bill.recurrence) } : row;
  });
  const selected = rows.find((row) => row.id === selectedId) || (review ? queue?.rows.find((row) => row.id === selectedId) : undefined) || null;
  // Edit from the deck opens the edit sheet on a row that may be in another week; saving it keeps the card.
  const fixing = review && Boolean(selected) && Boolean(deck && deck.order.includes(selectedId));

  // Old links: ?edit=<id> (a bucket's transaction list) opens that row's edit; ?add=1 opens Add. Once.
  useEffect(() => {
    if (!week || opened.current) return;
    opened.current = true;
    const edit = search.get("edit");
    const add = search.get("add");
    if (!edit && add !== "1") return;
    const row = edit ? week.rows.find((item) => item.id === edit) : undefined;
    go((next) => {
      next.delete("edit");
      next.delete("add");
      if (row) next.set("txn", row.id);
    }, true);
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    if (row) {
      setDraft(draftFrom(row));
      setError("");
      setMode("edit");
    } else if (add === "1") {
      openAdd();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [week]);

  // Moving to a different row (or closing the panel) ends an edit. An edit opened from an old link starts
  // with no row in the URL, so it survives the URL catching up.
  const lastSelected = useRef(selectedId);
  useEffect(() => {
    if (lastSelected.current && lastSelected.current !== selectedId) setMode((current) => (current === "edit" || current === "recur" ? "" : current));
    lastSelected.current = selectedId;
    setResetting(false);
    setResetError("");
    setStopping(false);
  }, [selectedId]);

  // The panel and the week live in the URL, so back closes the panel or steps back a week. Native history
  // keeps it in the browser: no server round trip, and a row still opens while offline.
  function go(patch: (next: URLSearchParams) => void, replace = false) {
    const href = hrefWith(new URLSearchParams(window.location.search), patch);
    if (replace) window.history.replaceState(null, "", href);
    else window.history.pushState(null, "", href);
  }

  function stepWeek(target: string) {
    setMode((current) => (current === "add" ? current : ""));
    go((next) => {
      next.set("week", target);
      next.delete("txn");
    });
  }

  function retry() {
    setFailed(false);
    if (!week) restart();
    setRevision((value) => value + 1);
  }

  function visibleBuckets(current = "") {
    return buckets.filter((item) => !item.hidden || item.slug === current);
  }

  function openAdd() {
    if (offline) return;
    const list = visibleBuckets();
    const fallback = list.some((item) => item.slug === "dining-out") ? "dining-out" : list[0]?.slug || "";
    idem.current = "";
    setDraft({ ...BLANK, date: week?.today || "", category: fallback });
    setError("");
    if (selectedId) go((next) => next.delete("txn"), true);
    setMode("add");
  }

  function openEdit() {
    if (!selected || panelOffline) return;
    setDraft(draftFrom(selected));
    setError("");
    setMode("edit");
  }

  // Make recurring: a bill seeded from the row (name, amount, the next date on the row's day, the row's account
  // when Bills can pay from it). Joe confirms; nothing is written until Save.
  function openRecur() {
    if (!selected || panelOffline) return;
    const today = week?.today || "";
    idem.current = "";
    setRecur({
      name: selected.payee,
      amount: dollars(selected.amountCents),
      recurrence: "monthly",
      dueDate: nextAutopay({ dueDate: selected.date, recurrence: "monthly" }, today) || selected.date,
      accountId: payFrom.length === 1 ? payFrom[0].id : "",
    });
    setError("");
    setMode("recur");
  }

  function changeRecur(partial: Partial<Recur>) {
    setRecur((current) => {
      const next = { ...current, ...partial };
      // A new cadence moves the suggested date to match, from the row's own date.
      if (partial.recurrence && selected) next.dueDate = nextAutopay({ dueDate: selected.date, recurrence: partial.recurrence }, week?.today || "") || current.dueDate;
      return next;
    });
    setError("");
  }

  async function saveRecur(event: FormEvent) {
    event.preventDefault();
    if (!selected || savingRef.current) return;
    if (panelOffline) {
      setError("Can’t edit offline");
      return;
    }
    const name = recur.name.trim().replace(/\s+/g, " ");
    const cents = parseAmount(recur.amount);
    if (!name) return setError("Enter a name.");
    if (!cents) return setError("Enter an amount.");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(recur.dueDate)) return setError("Enter a valid date.");
    if (!recur.accountId) return setError("Choose an account.");
    const category = selected.category && buckets.some((item) => item.slug === selected.category) ? selected.category : null;
    savingRef.current = true;
    setSaving(true);
    setError("");
    try {
      if (!idem.current) idem.current = crypto.randomUUID();
      const response = await fetch("/api/finance/bills", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": idem.current },
        body: JSON.stringify({ name, amountCents: cents, dueDate: recur.dueDate, recurrence: recur.recurrence, category, accountId: recur.accountId, txnId: selected.id }),
      });
      const body = (await response.json().catch(() => ({}))) as { detail?: string };
      if (!response.ok) {
        setError(body.detail || "Couldn’t save.");
        return;
      }
      await loadBills();
      setMode("");
    } catch {
      setError("Couldn’t save.");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  async function stopRecurring(bill: Bill) {
    if (savingRef.current) return;
    if (panelOffline) {
      setResetError("Can’t edit offline");
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setResetError("");
    try {
      const response = await fetch(`/api/finance/bills/${encodeURIComponent(bill.id)}`, { method: "DELETE" });
      if (!response.ok && response.status !== 404) {
        setResetError("Couldn’t stop it.");
        return;
      }
      await loadBills();
      setStopping(false);
    } catch {
      setResetError("Couldn’t stop it.");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  function closeForm() {
    setMode("");
    setError("");
  }

  function closePanel() {
    setMode("");
    setError("");
    setResetting(false);
    setStopping(false);
    go((next) => next.delete("txn"));
  }

  function markBusy(on: boolean) {
    reviewBusyRef.current = on;
    setReviewBusy(on);
  }

  const deckKeep = useCallback(
    async (row: DeckRow): Promise<boolean> => {
      const current = deckRef.current;
      if (reviewBusyRef.current || !current || !current.order.includes(row.id)) return false;
      const bucket = bucketFor(current, current.rows[row.id] || row) as string | null;
      markBusy(true);
      setReviewError("");
      try {
        const response = await fetch(`/api/finance/transactions/${encodeURIComponent(row.id)}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(keepPatch(row, bucket)),
        });
        if (!response.ok) throw new Error("keep");
        deckTouched.current = true;
        setDeck((now) => (now ? (keepCard(now, row.id, Date.now(), { bucket }) as Deck) : now));
        return true;
      } catch {
        setReviewError("Couldn’t save. Nothing changed.");
        return false;
      } finally {
        markBusy(false);
      }
    },
    [],
  );

  const deckLater = useCallback((row: DeckRow) => {
    setReviewError("");
    setDeck((current) => (current ? (laterCard(current, row.id, Date.now()) as Deck) : current));
  }, []);

  const deckPick = useCallback((row: DeckRow, slug: string) => {
    setDeck((current) => (current ? (pickBucket(current, row.id, slug) as Deck) : current));
  }, []);

  const deckEdit = useCallback(
    (row: DeckRow) => {
      if (panelOffline) return;
      const full = queue?.rows.find((item) => item.id === row.id) || (row as unknown as Row);
      setDraft(draftFrom({ ...full, ...row } as Row));
      setError("");
      setMode("edit");
      go((next) => next.set("txn", row.id));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [panelOffline, queue],
  );

  const deckUndo = useCallback(async () => {
    const entry = deckRef.current ? lastEntry(deckRef.current) : null;
    if (!entry || reviewBusyRef.current) return;
    markBusy(true);
    setReviewError("");
    // Counts the requests that went through, so a half-done Undo says so; the entry stays for a retry.
    let done = 0;
    try {
      for (const step of undoRequests(entry) as { method: string; path: string; body?: unknown }[]) {
        const response = await fetch(step.path, {
          method: step.method,
          ...(step.body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(step.body) } : {}),
        });
        if (!response.ok) throw new Error("undo");
        done += 1;
      }
      deckTouched.current = true;
      setDeck((current) => (current ? (undoEntry(current, entry) as Deck) : current));
    } catch {
      setReviewError(done ? "Undo half done. Try again." : "Couldn’t undo.");
    } finally {
      markBusy(false);
    }
  }, []);

  function leaveReview() {
    // The effect on `review` drops the deck and reloads; stop dealing now, before the URL catches up.
    setDealFrom(0);
    setDeck(null);
    setReviewError("");
    go((next) => next.delete("review"));
  }

  function change(partial: Partial<Draft>) {
    setDraft((current) => ({ ...current, ...partial }));
    setError("");
  }

  const amountCents = parseAmount(draft.amount);
  const nextPayee = draft.payee.trim().replace(/\s+/g, " ");
  const nextCategory = draft.kind === "expense" || draft.kind === "refund" ? draft.category || null : null;
  const nextTags = tagList(draft.tags);
  const nextNote = draft.note.trim();
  const coreChanged =
    mode === "edit" && Boolean(selected) &&
    (nextPayee !== selected?.payee || amountCents !== Math.abs(selected?.amountCents || 0) || draft.date !== selected?.date || draft.kind !== selected?.type || nextCategory !== (selected?.category || null));
  const notesChanged = mode === "edit" && Boolean(selected) && (nextNote !== (selected?.note || "") || nextTags.join("\n") !== (selected?.tags || []).join("\n"));
  const excludedChanged = mode === "edit" && Boolean(selected) && draft.excluded !== (selected?.excluded === true);
  const canSave = !saving && !panelOffline && (mode === "add" || mode === "recur" || coreChanged || notesChanged || excludedChanged);
  const saveLabel = saving ? "Saving…" : mode === "edit" && selected?.source === "ledger" && coreChanged ? "Save correction" : "Save";

  async function save(event: FormEvent) {
    event.preventDefault();
    if (savingRef.current) return;
    if (panelOffline) {
      setError("Can’t edit offline");
      return;
    }
    if (!nextPayee) {
      setError("Enter a name.");
      document.getElementById("txn-payee")?.focus();
      return;
    }
    if (!amountCents) {
      setError("Enter an amount.");
      document.getElementById("txn-amount")?.focus();
      return;
    }
    const editing = mode === "edit" ? selected : null;
    if (mode === "edit" && (!editing || (!coreChanged && !notesChanged && !excludedChanged))) return;
    const core = { payee: nextPayee, amountCents, date: draft.date, type: draft.kind, category: nextCategory };
    // On an edit, send the core fields only when one changed, so a note or tags edit is never a correction.
    const payload = editing
      ? { ...(coreChanged ? core : {}), ...(notesChanged ? { note: nextNote, tags: nextTags } : {}), ...(excludedChanged ? { excluded: draft.excluded } : {}), ...(fixing ? { reviewed: true } : {}) }
      : core;
    savingRef.current = true;
    setSaving(true);
    setError("");
    try {
      if (!idem.current) idem.current = crypto.randomUUID();
      const response = await fetch(editing ? `/api/finance/transactions/${editing.id}` : "/api/finance/transactions", {
        method: editing ? "PATCH" : "POST",
        headers: { "content-type": "application/json", ...(editing ? {} : { "idempotency-key": idem.current }) },
        body: JSON.stringify(payload),
      });
      const body = (await response.json().catch(() => ({}))) as { detail?: string; field?: string; id?: string };
      if (!response.ok) {
        setError(body.detail || "Couldn’t save.");
        if (body.field === "payee") document.getElementById("txn-payee")?.focus();
        if (body.field === "amount") document.getElementById("txn-amount")?.focus();
        return;
      }
      const fresh = await load().catch(() => null);
      setMode("");
      if (fixing && editing) {
        // An edited card counts as kept; Undo brings it back (the edit itself stays), so the deck holds the saved row.
        const saved = (body.id === editing.id ? body : fresh?.rows.find((row) => row.id === editing.id)) as DeckRow | undefined;
        deckTouched.current = true;
        setDeck((current) => (current ? (keepCard(current, editing.id, Date.now(), { bucket: nextCategory, edited: true, row: saved }) as Deck) : current));
        go((next) => next.delete("txn"), true);
      }
      // A date moved out of this week takes the row with it; its panel closes.
      if (editing && fresh && !fresh.rows.some((row) => row.id === editing.id)) go((next) => next.delete("txn"), true);
    } catch {
      setError("Couldn’t save.");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  async function reset() {
    if (!selected || savingRef.current) return;
    if (panelOffline) {
      setResetError("Can’t edit offline");
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setResetError("");
    try {
      const response = await fetch(`/api/finance/transactions/${selected.id}/reset-ledger`, { method: "POST" });
      if (!response.ok) {
        setResetError("Couldn’t reset.");
        return;
      }
      setResetting(false);
      await load().catch(() => null);
    } catch {
      setResetError("Couldn’t reset.");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  function bucketName(slug: string | null) {
    if (!slug) return "Uncategorized";
    return buckets.find((item) => item.slug === slug)?.name || CATEGORIES.find((item) => item.slug === slug)?.name || slug;
  }

  function ledgerLine(value: LedgerValue | null) {
    if (!value) return "";
    return `${value.category ? bucketName(value.category) : "Uncategorized"} · ${txnAmount(value.amountCents)}`;
  }

  const hidden = new Set(Array.isArray(week?.hidden) ? week.hidden : []);
  const view = transactionsView(rows, hidden, week?.today || "");
  const isCurrent = Boolean(week) && !week?.nextWeek;
  // Any day of a week asks for that week; the server answers with its Monday.
  const wantedWeek = isRealYmd(weekParam) ? weekStart(weekParam) : "";
  const weekPending = Boolean(week) && Boolean(wantedWeek) && week?.weekStart !== wantedWeek && !failed;
  const weekFailed = Boolean(week) && failed && !offline;
  const showBody = Boolean(week) && !bones && !showError && !showEmptyHold;

  // One form for Add and Edit. Edit adds Tags and Note; Add stays the four things a new row needs.
  const form = (
    <form id="txn-form" data-edit={mode || undefined} onSubmit={(event) => void save(event)} className={`space-y-5 ${mode === "edit" ? "px-5 py-4" : ""}`}>
      <label className="block text-meta text-muted" htmlFor="txn-payee">
        Name
        <input id="txn-payee" value={draft.payee} disabled={panelOffline} data-autofocus={mode === "add" ? "true" : undefined} maxLength={80} inputMode="text" enterKeyHint="next" autoComplete="off" className={FIELD} onChange={(event) => change({ payee: event.target.value })} />
      </label>
      <div className="flex gap-3">
        <label className="block min-w-0 flex-1 text-meta text-muted" htmlFor="txn-amount">
          Amount
          <input id="txn-amount" inputMode="decimal" enterKeyHint="next" autoComplete="off" value={draft.amount} disabled={panelOffline} className={FIELD} onChange={(event) => change({ amount: event.target.value })} />
        </label>
        <label className="block min-w-0 flex-1 text-meta text-muted" htmlFor="txn-date">
          Date
          <input id="txn-date" type="date" enterKeyHint="done" value={draft.date} disabled={panelOffline} className={FIELD} onChange={(event) => change({ date: event.target.value })} />
        </label>
      </div>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Kind">
        {KINDS.map(([kind, label]) => (
          <button key={kind} type="button" aria-pressed={draft.kind === kind} className={`${CHIP} ${draft.kind === kind ? "bg-ink text-page" : "border border-line text-ink"}`} onClick={() => change({ kind })}>
            {label}
          </button>
        ))}
      </div>
      {draft.kind === "expense" || draft.kind === "refund" ? (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Bucket">
          {visibleBuckets(draft.category).map((item) => (
            <button key={item.slug} type="button" aria-pressed={draft.category === item.slug} className={`${CHIP} ${draft.category === item.slug ? "bg-ink text-page" : "border border-line text-ink"}`} onClick={() => change({ category: item.slug })}>
              {item.name}
            </button>
          ))}
          <button type="button" aria-pressed={!draft.category} className={`${CHIP} ${!draft.category ? "bg-ink text-page" : "border border-line text-ink"}`} onClick={() => change({ category: "" })}>
            Uncategorized
          </button>
        </div>
      ) : null}
      {mode === "edit" ? (
        <>
          {spends(draft.kind) ? (
            <div className="flex min-h-14 items-center justify-between gap-3 rounded-[20px] border border-line px-4" data-txn-exclude="">
              <span className="min-w-0">
                <span className="block text-body font-medium text-ink">Exclude from spending</span>
                <span className="block text-meta text-muted">Stays listed; left out of every spending total</span>
              </span>
              <button type="button" role="switch" aria-checked={draft.excluded} aria-label="Exclude from spending" disabled={panelOffline} onClick={() => change({ excluded: !draft.excluded })} className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-end disabled:opacity-40">
                <span className={`relative h-[31px] w-[51px] rounded-full transition-colors duration-base ${draft.excluded ? "bg-brand" : "bg-subtle-border"}`}>
                  <span className={`absolute top-[2px] h-[27px] w-[27px] rounded-full bg-white shadow transition-[left] duration-base ${draft.excluded ? "left-[22px]" : "left-[2px]"}`} />
                </span>
              </button>
            </div>
          ) : null}
          <label className="block text-meta text-muted" htmlFor="txn-tags">
            Tags
            <input id="txn-tags" value={draft.tags} placeholder="Separate with commas" enterKeyHint="done" autoComplete="off" autoCapitalize="none" disabled={panelOffline} className={FIELD} onChange={(event) => change({ tags: event.target.value })} />
          </label>
          <label className="block text-meta text-muted" htmlFor="txn-note">
            Note
            <textarea id="txn-note" value={draft.note} rows={3} maxLength={500} disabled={panelOffline} className="mt-1.5 w-full min-w-0 resize-y rounded-xl border border-line bg-page px-3 py-2.5 text-base text-ink outline-none focus:border-2 focus:border-ink" onChange={(event) => change({ note: event.target.value })} />
          </label>
        </>
      ) : null}
      {error ? (
        <p role="alert" className="text-body text-warn">
          {error}
        </p>
      ) : null}
      {panelOffline ? <p className="text-body text-muted">Can’t edit offline</p> : null}
    </form>
  );

  const selectedBill = selected ? billFor.get(selected.id) || null : null;

  // Make recurring: the bill Bills will list, seeded from the row. Name, amount, how often, the next autopay, and
  // the account it is paid from (Bills' own rule: a cash account, not a card or a loan).
  const recurForm = (
    <form id="txn-recur-form" data-recur="" onSubmit={(event) => void saveRecur(event)} className="space-y-5 px-5 py-4">
      <label className="block text-meta text-muted" htmlFor="recur-name">
        Name
        <input id="recur-name" value={recur.name} maxLength={80} disabled={panelOffline} autoComplete="off" className={FIELD} onChange={(event) => changeRecur({ name: event.target.value })} />
      </label>
      <div className="flex gap-3">
        <label className="block min-w-0 flex-1 text-meta text-muted" htmlFor="recur-amount">
          Amount
          <input id="recur-amount" inputMode="decimal" autoComplete="off" value={recur.amount} disabled={panelOffline} className={FIELD} onChange={(event) => changeRecur({ amount: event.target.value })} />
        </label>
        <label className="block min-w-0 flex-1 text-meta text-muted" htmlFor="recur-date">
          Next autopay
          <input id="recur-date" type="date" value={recur.dueDate} disabled={panelOffline} className={FIELD} onChange={(event) => changeRecur({ dueDate: event.target.value })} />
        </label>
      </div>
      <div className="flex flex-wrap gap-2" role="group" aria-label="How often">
        {RECURRENCES.map(([value, label]) => (
          <button key={value} type="button" aria-pressed={recur.recurrence === value} className={`${CHIP} ${recur.recurrence === value ? "bg-ink text-page" : "border border-line text-ink"}`} onClick={() => changeRecur({ recurrence: value })}>
            {label}
          </button>
        ))}
      </div>
      <div>
        <p className="text-meta text-muted">Paid from</p>
        {payFrom.length ? (
          <div className="mt-1.5 flex flex-wrap gap-2" role="group" aria-label="Paid from">
            {payFrom.map((account) => (
              <button key={account.id} type="button" aria-pressed={recur.accountId === account.id} className={`${CHIP} ${recur.accountId === account.id ? "bg-ink text-page" : "border border-line text-ink"}`} onClick={() => changeRecur({ accountId: account.id })}>
                {account.name}
              </button>
            ))}
          </div>
        ) : (
          <p className="mt-1.5 text-body text-muted">Add a checking or savings account on Accounts first.</p>
        )}
      </div>
      <p className="text-meta text-muted">It shows on Bills. Stop recurring removes it again.</p>
      {error ? (
        <p role="alert" className="text-body text-warn">
          {error}
        </p>
      ) : null}
      {panelOffline ? <p className="text-body text-muted">Can’t edit offline</p> : null}
    </form>
  );

  // The Recurring line shows only once Bills has been read, for spending rows.
  const recurringSection =
    selected && bills && spends(selected.type) ? (
      <section className="mt-6" data-recurring={selectedBill ? "on" : "off"}>
        <h3 className="text-meta text-muted">Recurring</h3>
        {selectedBill ? (
          <>
            <p className="mt-1 text-body text-ink" data-recurring-line="">
              {cadence(selectedBill.recurrence)} · next autopay {billDay(nextAutopay(selectedBill, week?.today || "") || selectedBill.dueDate, week?.today || "")}
            </p>
            {!panelOffline ? (
              <button type="button" data-txn-action="stop-recurring" className="mt-1 inline-flex min-h-11 items-center text-body font-medium text-accent" onClick={() => { setResetError(""); setStopping(true); }}>
                Stop recurring…
              </button>
            ) : null}
          </>
        ) : !panelOffline ? (
          <button type="button" data-txn-action="recur" className="mt-1 inline-flex min-h-11 items-center text-body font-medium text-accent" onClick={openRecur}>
            Make recurring…
          </button>
        ) : (
          <p className="mt-1 text-body text-muted">Not recurring</p>
        )}
      </section>
    ) : null;

  const offlineNote = panelOffline ? (
    <p role="status" data-state="offline" className="mt-4 rounded-2xl bg-table-header px-4 py-3 text-left text-body text-ink dark:bg-white/10">
      Can’t edit offline
    </p>
  ) : null;

  const detail =
    overlayHold === "error" ? (
      <LoadError onRetry={retry} />
    ) : !week && failed ? (
      <LoadError onRetry={retry} />
    ) : overlayHold === "skel" || !week ? (
      <div data-skeleton="transaction" aria-busy="true" className="px-5 py-4">
        <TextLine height={24} width={120} />
        <TextLine height={12} width={160} className="mt-3" />
      </div>
    ) : mode === "edit" && selected ? (
      form
    ) : mode === "recur" && selected ? (
      recurForm
    ) : selected ? (
      <div className="px-5 py-4" data-txn-detail={selected.id}>
        <p className={`text-title font-medium tabular-nums ${selected.amountCents > 0 ? "text-gain" : "text-ink"}`}>{txnAmount(selected.amountCents)}</p>
        <p className="mt-1 text-meta text-muted">{txnLine(selected, hidden)}</p>
        <FieldGroup label="facts" className="mt-5">
          <FactRow icon="calendar" label="Date" fact="date">
            {dayLabel(selected.date)}
          </FactRow>
          {selected.type === "expense" || selected.type === "refund" ? (
            <FactRow icon="list" label="Bucket" fact="bucket">
              <span className="truncate">{bucketName(selected.category)}</span>
            </FactRow>
          ) : (
            <FactRow icon="status" label="Kind" fact="kind">
              {selected.type === "income" ? "Income" : "Transfer"}
            </FactRow>
          )}
          {selected.accountMask && /^\d{4}$/.test(selected.accountMask) ? (
            <FactRow icon="finance" label="Account" fact="account">
              <span className="tabular-nums">•••• {selected.accountMask}</span>
            </FactRow>
          ) : null}
          {selected.tags && selected.tags.length ? (
            <FactRow icon="hash" label="Tags" fact="tags">
              <span className="truncate" data-txn-tags="">
                {selected.tags.join(", ")}
              </span>
            </FactRow>
          ) : null}
        </FieldGroup>
        <Link href={historyHref(selected.payee, asOf)} data-txn-action="history" className="mt-1 inline-flex min-h-11 items-center text-body font-medium text-accent">
          History for {selected.payee}
        </Link>
        {selected.note ? (
          <p className="mt-4 whitespace-pre-wrap break-words text-body text-ink" data-txn-note="">
            {selected.note}
          </p>
        ) : null}
        {recurringSection}
        {selected.original ? (
          <section className="mt-6" data-ledger={hasConflict(selected) ? "conflict" : "corrected"}>
            <h3 className="text-meta text-muted">From Ledger</h3>
            <dl className="mt-1 border-t border-line text-body">
              <div className="flex min-h-11 items-center justify-between gap-3 border-b border-line py-2">
                <dt className="text-muted">Original from Ledger</dt>
                <dd className="text-right tabular-nums">{ledgerLine(selected.original)}</dd>
              </div>
              {selected.correction ? (
                <div className="flex min-h-11 items-center justify-between gap-3 border-b border-line py-2">
                  <dt className="text-muted">Your correction</dt>
                  <dd className="text-right tabular-nums">{ledgerLine(selected.correction)}</dd>
                </div>
              ) : null}
              {hasConflict(selected) ? (
                <div className="flex min-h-11 items-center justify-between gap-3 border-b border-line py-2">
                  <dt className="text-muted">Latest Ledger import</dt>
                  <dd className="text-right tabular-nums">{ledgerLine(selected.latest)}</dd>
                </div>
              ) : null}
            </dl>
            {hasConflict(selected) ? (
              <button type="button" disabled={panelOffline} className="mt-3 inline-flex min-h-11 items-center text-body font-medium text-accent disabled:opacity-40" onClick={() => { setResetError(""); setResetting(true); }}>
                Reset to Ledger…
              </button>
            ) : null}
          </section>
        ) : null}
        {offlineNote}
      </div>
    ) : (
      <p className="px-5 py-16 text-center text-body text-muted">That transaction is not here.</p>
    );

  const panelAction =
    (mode === "edit" || mode === "recur") && selected ? (
      <button type="submit" form={mode === "recur" ? "txn-recur-form" : "txn-form"} disabled={!canSave} className="inline-flex h-11 min-w-11 items-center justify-center bg-transparent p-0 disabled:opacity-50">
        <span className="inline-flex h-8 items-center justify-center rounded-xl bg-brand px-3.5 text-body font-medium text-on-brand">{saveLabel}</span>
      </button>
    ) : selected && !panelOffline ? (
      <button type="button" data-txn-action="edit" onClick={openEdit} className="inline-flex h-11 items-center px-2 text-body font-medium text-accent">
        Edit
      </button>
    ) : null;

  function panel(panelWide: boolean) {
    const editing = (mode === "edit" || mode === "recur") && Boolean(selected);
    return (
      <OverlayPanel
        wide={panelWide}
        depth={editing ? 1 : 0}
        title={editing ? (mode === "recur" ? "Make recurring" : "Edit transaction") : selected?.payee || "Transaction"}
        onClose={closePanel}
        onBack={editing ? (fixing ? closePanel : closeForm) : undefined}
        form={editing}
        slim={editing}
        sheet={editing}
        confirming={resetting || stopping}
        action={panelAction}
      >
        {detail}
      </OverlayPanel>
    );
  }

  const addSheet = (sheetWide: boolean) => (
    <Sheet
      title="Add expense or income"
      dock={sheetWide ? "panel" : "sheet"}
      header="slim"
      formId="txn-form"
      saveLabel={saveLabel}
      saveDisabled={!canSave}
      onClose={closeForm}
      titleClassName="finance-type text-section font-medium"
    >
      <div className={sheetWide ? "" : "pt-3"}>{form}</div>
    </Sheet>
  );

  const panelOpen = Boolean(selectedId);
  const sideOpen = wide && (panelOpen || mode === "add");

  return (
    <main
      className="finance-type relative mx-auto w-full min-w-0 max-w-[1080px] text-ink"
      data-ready={showError ? "error" : week && !bones ? "true" : undefined}
      data-transactions={showError ? "error" : bones ? "skeleton" : !week ? "loading" : rows.length ? "list" : "empty"}
      data-layout={wide ? "panel" : "sheet"}
    >
      <header className="relative flex items-end justify-between gap-3 px-5 pt-2 lg:max-w-[600px]">
        {skeletonOn && refreshing && week ? <RefreshBar /> : null}
        <div className="min-w-0">
          <p className="text-meta text-muted"><Wordmark /></p>
          <h1 className="sr-only">Transactions</h1>
        </div>
        {queue && queue.count > 0 && !review ? (
          <button type="button" data-txn-action="review" onClick={() => go((next) => next.set("review", "1"))} className="mb-1 ml-auto mr-3 inline-flex min-h-11 min-w-11 shrink-0 items-center justify-end text-body font-medium text-accent">
            Sort {queue.count}
          </button>
        ) : null}
        <button
          type="button"
          aria-label="Add expense or income"
          disabled={offline || !week}
          onClick={openAdd}
          className="mb-1 inline-flex min-h-11 min-w-11 shrink-0 items-center justify-end text-body font-medium text-accent transition-opacity duration-base ease-fade disabled:opacity-40"
        >
          Add
        </button>
      </header>
      <div className="mt-3">
        <FinanceTabs />
      </div>
      <div className={sideOpen ? "flex min-w-0 items-start gap-6" : "min-w-0"}>
        <div className="min-w-0 flex-1 pb-10 lg:max-w-[600px]">
          {offline ? (
            <p role="status" data-state="offline" className="mx-5 mt-3 rounded-2xl bg-table-header px-4 py-3 text-left text-body text-ink dark:bg-white/10">
              Can’t edit offline
            </p>
          ) : null}
          {review ? null : <TransactionSearch q={searchQ} bucket={searchBucket} kind={searchKind} asOf={asOf} buckets={buckets} offline={offline} />}
          {bones && !searching && !review ? <TransactionsSkeleton /> : null}
          {showError && !searching && !review ? <LoadError onRetry={retry} /> : null}
          {showEmptyHold && !searching && !review ? <p className="px-5 py-16 text-center text-body" data-state="empty">No transactions this week</p> : null}
          {!week && !skeletonOn && !failed && !searching && !review ? <p className="px-5 py-8 text-body text-muted">Loading…</p> : null}
          {review ? (
            <SortDeck
              deck={deck}
              loaded={Boolean(queue)}
              failed={queueFailed && !deck}
              busy={reviewBusy}
              error={reviewError}
              paused={mode === "edit" || mode === "add" || Boolean(selectedId)}
              offline={offline}
              buckets={buckets}
              today={queue?.today || week?.today || ""}
              onKeep={deckKeep}
              onLater={deckLater}
              onPick={deckPick}
              onUndo={() => void deckUndo()}
              onEdit={deckEdit}
              onRetry={() => void loadQueue()}
              onClose={leaveReview}
            />
          ) : null}
          {showBody && week && !searching && !review ? (
            <div className="reveal px-5" data-reveal="transactions" data-week={week.weekStart}>
              <div className="-mx-3 mt-3 flex items-center justify-between gap-2" data-week-nav="true">
                <button type="button" aria-label="Previous week" className="grid h-11 w-11 shrink-0 place-items-center" onClick={() => stepWeek(week.previousWeek)}>
                  <Icon name="back" size={18} />
                </button>
                <div className="min-w-0 text-center">
                  <h2 className="text-body font-medium">{week.label}</h2>
                  {week.daysLeft != null ? <p className="text-meta text-muted">{week.daysLeft} days left</p> : null}
                </div>
                <button type="button" aria-label={week.nextWeek ? "Next week" : "Next week, unavailable"} disabled={!week.nextWeek} className="grid h-11 w-11 shrink-0 place-items-center disabled:opacity-40" onClick={() => week.nextWeek && stepWeek(week.nextWeek)}>
                  <Icon name="chevron" size={18} />
                </button>
              </div>
              {weekFailed ? (
                <LoadError onRetry={retry} />
              ) : (
                <div className={weekPending ? "opacity-50" : undefined} aria-busy={weekPending || undefined}>
                  <section className="pt-3" data-headline="transactions" data-spent={view.spentCents} data-in={view.inCents} data-count={view.count}>
                    <p className="text-meta text-muted">{isCurrent ? "Spent this week" : "Spent"}</p>
                    <p className="mt-2 leading-none tabular-nums text-ink">
                      <span className="text-ui-40 font-normal tracking-tight">{money(view.spentCents)}</span>
                    </p>
                    <p className="mt-2 text-meta text-muted" data-summary="">
                      {transactionsSummary(view)}
                    </p>
                  </section>
                  {rows.length === 0 ? (
                    <p className="py-16 text-center text-body" data-state="empty">
                      No transactions this week
                    </p>
                  ) : (
                    view.days.map((day) => (
                      <section key={day.date} className="mt-6" data-day={day.date}>
                        <h3 className="text-meta text-muted">{day.label}</h3>
                        <ul className="mt-1 border-t border-line">
                          {day.rows.map((row: Row) => {
                            const current = row.id === selectedId;
                            return (
                              <li key={row.id} className={`border-b border-line ${current ? "row-selected -mx-3 rounded-xl px-3" : ""}`}>
                                <button
                                  type="button"
                                  aria-label={row.payee}
                                  aria-current={current ? "true" : undefined}
                                  data-txn={row.id}
                                  className="flex min-h-[60px] w-full min-w-0 items-center gap-3 py-2.5 text-left text-ink"
                                  onClick={() => {
                                    if (mode === "add") setMode("");
                                    go((next) => next.set("txn", row.id), Boolean(selectedId));
                                  }}
                                >
                                  <span className="min-w-0 flex-1">
                                    <span className="flex items-baseline justify-between gap-3">
                                      <span className="min-w-0 truncate text-body">{row.payee}</span>
                                      <span className={`shrink-0 text-body font-medium tabular-nums ${row.amountCents > 0 ? "text-gain" : ""}`}>{txnAmount(row.amountCents)}</span>
                                    </span>
                                    <span className="mt-0.5 block truncate text-meta text-muted" data-txn-line="">
                                      {txnLine(row, hidden)}
                                    </span>
                                  </span>
                                  <Icon name="chevron" size={16} className="shrink-0 text-inactive" />
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      </section>
                    ))
                  )}
                </div>
              )}
              <ExportCsv offline={offline} />
            </div>
          ) : null}
        </div>
        {wide && panelOpen && mode !== "add" ? panel(true) : null}
        {wide && mode === "add" ? addSheet(true) : null}
      </div>
      {!wide && panelOpen && mode !== "add" ? panel(false) : null}
      {!wide && mode === "add" ? addSheet(false) : null}
      {stopping && selected && selectedBill ? (
        <ConfirmDialog
          title="Stop recurring?"
          detail={`${selectedBill.name} comes off Bills. The transaction stays.`}
          error={resetError}
          confirmLabel="Stop"
          confirmDisabled={saving || panelOffline}
          onCancel={() => setStopping(false)}
          onConfirm={() => void stopRecurring(selectedBill)}
        />
      ) : null}
      {resetting && selected ? (
        <ConfirmDialog
          title="Reset to Ledger?"
          detail={selected.latest ? `Use ${ledgerLine(selected.latest)} from Ledger.` : undefined}
          error={resetError}
          confirmLabel="Reset"
          confirmDisabled={saving || panelOffline}
          confirmClassName="order-2 inline-flex h-11 min-w-11 flex-1 items-center justify-center rounded-xl bg-brand text-body font-medium text-on-brand disabled:opacity-50"
          onCancel={() => setResetting(false)}
          onConfirm={() => void reset()}
        />
      ) : null}
    </main>
  );
}
