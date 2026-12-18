"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import {
  filterRows,
  filtersOn,
  groupByDay,
  isUnsorted,
  earlierEnd,
  laterEnd,
  rowAmount,
  sortFan,
  weekBars,
  windowDates,
  windowEnd,
  windowLabel,
  windowRows,
  windowWeeks,
} from "../lib/activity.mjs";
import { billDay, cadence, nextAutopay } from "../lib/bills-view.mjs";
import { addDays, isRealYmd, money, weekStart } from "../lib/finance.mjs";
import { historyHref } from "../lib/history-view.mjs";
import { bucketColors, bucketIcon } from "../lib/now.mjs";
import { readOverlayHold } from "../lib/overlay-motion.mjs";
import { readSkeletonHold } from "../lib/skeleton-gate.mjs";
import { bucketFor, createDeck, keepCard, keepPatch, lastEntry, laterCard, pickBucket, undoEntry, undoRequests } from "../lib/sort-deck.mjs";
import { dayLabel, hasConflict, txnAmount, txnLine } from "../lib/transactions-view.mjs";
import { Wordmark } from "./Brand";
import { ExportCsv } from "./ExportCsv";
import { FinanceTabs } from "./FinanceTabs";
import { Icon } from "./Icon";
import { ListRow } from "./ListRow";
import { useOverlayHolds, useSkeletonHolds, useSkeletons } from "./LivePages";
import { Money } from "./Money";
import { Notice } from "./Notice";
import { ConfirmDialog } from "./OverlayPanel";
import { Segmented } from "./Segmented";
import { SettingsLink } from "./SettingsLink";
import { useSkeletonPhase } from "./SkeletonHold";
import { overlayKeyboard, placeOnVisualViewport } from "./Sheet";
import { RefreshBar, TextLine, TransactionsSkeleton } from "./Skeleton";
import { SortCard } from "./SortCard";
import { SortDeck, type Deck, type DeckRow } from "./SortDeck";
import { WeekBars, type WeekBar } from "./WeekBars";

/**
 * FX Finance Activity: "What happened, and is it sorted?"
 *
 * The last seven days as bars (tap one to filter to that day), the Sort card when Ledger rows wait to be sorted,
 * bucket chips and search, and every row grouped by day. A row opens one sheet that fixes it: kind, bucket,
 * repeating, left out of spending, note and tags, and the Ledger correction. Saving also counts as sorting it.
 * The window, the picked day, the bucket, the search and the open row all live in the URL. The logic is in
 * lib/activity.mjs.
 */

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
  uncategorized?: boolean;
  original: LedgerValue | null;
  latest: LedgerValue | null;
  correction: LedgerValue | null;
  accountMask?: string;
  note?: string | null;
  tags?: string[];
  excluded?: boolean;
  reviewed?: boolean;
  guess?: string | null;
  /** Set on screen from Bills: how often the bill made from this row repeats ("Monthly"). */
  recurring?: string;
};

/** A week as the server answers it; the screen reads the one or two weeks its seven days touch. */
type Page = { weekStart: string; today: string; hidden?: string[]; rows: Row[] };
type Win = { end: string; today: string; hidden: string[]; rows: Row[] };
type Found = { key: string; total: number; rows: Row[] };

/** A bill as Bills lists it; txnId names the transaction it was made from (FN-8). */
type Bill = { id: string; name: string; dueDate: string; recurrence: string; txnId: string | null };
type PayFrom = { id: string; name: string };
type Recur = { name: string; amount: string; recurrence: string; dueDate: string; accountId: string };
type Bucket = { slug: string; name: string; hidden: boolean };
type Draft = { payee: string; amount: string; date: string; kind: string; category: string; tags: string; note: string; excluded: boolean };

const RECURRENCES: [string, string][] = [
  ["weekly", "Weekly"],
  ["monthly", "Monthly"],
  ["yearly", "Yearly"],
];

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

const KINDS = ["Expense", "Income", "Transfer", "Refund"] as const;
type KindLabel = (typeof KINDS)[number];

const FIELD = "mt-1.5 min-h-12 w-full min-w-0 rounded-[14px] bg-well px-3.5 text-base text-ink outline-none focus:outline focus:outline-2 focus:outline-ink disabled:opacity-50";
const PICK = "ds-chip ds-focus";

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
  for (const key of ["q", "bucket", "day", "end"]) if (!next.get(key)) next.delete(key);
  const query = next.toString();
  return query ? `/finance/transactions?${query}` : "/finance/transactions";
}

export function FinanceTransactions() {
  const search = useSearchParams();
  const asOf = search.get("asOf") || "";
  const endParam = search.get("end") || "";
  const weekParam = search.get("week") || "";
  const selectedId = search.get("txn") || "";
  const searchQ = (search.get("q") || "").trim();
  const bucketParam = search.get("bucket") || "";
  const dayParam = search.get("day") || "";
  const review = search.get("review") === "1";
  const skeletonOn = useSkeletons();
  const holdsOn = useSkeletonHolds();
  const hold = readSkeletonHold(search, holdsOn);
  const overlayHold = readOverlayHold(search, useOverlayHolds());
  const [win, setWin] = useState<Win | null>(null);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [buckets, setBuckets] = useState<Bucket[]>(CATEGORIES);
  const [wide, setWide] = useState(false);
  const [tone, setTone] = useState("");
  // The sheet: a row's sheet opens from the URL (?txn=); Add and the Repeats step are modes on top of it.
  const [mode, setMode] = useState<"" | "add" | "recur">("");
  const [draft, setDraft] = useState<Draft>(BLANK);
  const [draftFor, setDraftFor] = useState("");
  // Bills, read for Repeats. null until read; a failed read hides Repeats (no control that can't work).
  const [bills, setBills] = useState<Bill[] | null>(null);
  const [payFrom, setPayFrom] = useState<PayFrom[]>([]);
  const [recur, setRecur] = useState<Recur>({ name: "", amount: "", recurrence: "monthly", dueDate: "", accountId: "" });
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState("");
  // Search across all time (FE): the words go to the server once typing settles; chips and the day narrow the answer.
  const [text, setText] = useState(searchQ);
  const committed = useRef(searchQ);
  const [found, setFound] = useState<Found | null>(null);
  const [searchFailed, setSearchFailed] = useState(false);
  const [searchRevision, setSearchRevision] = useState(0);
  const searchTicket = useRef(0);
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
  const hadWindow = useRef(false);
  // Read by the deck's handlers so a quick second swipe or Undo sees the latest state, not a stale closure.
  const deckRef = useRef<Deck | null>(null);
  deckRef.current = deck;
  const reviewBusyRef = useRef(false);
  const idem = useRef("");
  const savingRef = useRef(false);
  const ticket = useRef(0);
  const opened = useRef(false);
  // The asOf-aware today from the last answer, so a link to a future week can skip the read that would fail.
  const knownToday = useRef("");
  // The open row as of now, read after an await so a slow save never closes a sheet opened since.
  const selectedRef = useRef(selectedId);
  selectedRef.current = selectedId;
  const offline = tone === "offline";
  const panelOffline = overlayHold === "offline" || offline;

  const pending = !win && !failed && hold !== "refresh" && hold !== "empty" && hold !== "error" && hold !== "skel";
  const { phase, refreshing, restart } = useSkeletonPhase(skeletonOn, hold, pending, Boolean(win) || hold === "refresh" || hold === "empty", failed && !win);
  const bones = skeletonOn && (hold === "skel" || phase === "skeleton");
  const showError = !offline && ((skeletonOn && hold === "error") || (failed && !win && !(skeletonOn && phase === "skeleton")));
  const showEmptyHold = skeletonOn && hold === "empty";

  // The window: read the week holding its last day (this week by default), then the week before when the seven
  // days reach into it. The first answer says what today is (an asOf pin included), so the window follows it.
  const load = useCallback(async () => {
    const mine = ++ticket.current;
    const read = async (week: string) => {
      const params = new URLSearchParams();
      if (asOf) params.set("asOf", asOf);
      if (week) params.set("week", week);
      const response = await fetch(`/api/finance/transactions${params.size ? `?${params.toString()}` : ""}`, { cache: "no-store" });
      if (!response.ok) throw Object.assign(new Error("transactions"), { status: response.status });
      return (await response.json()) as Page;
    };
    const wanted = isRealYmd(endParam) ? endParam : isRealYmd(weekParam) ? addDays(weekStart(weekParam), 6) : "";
    // A link to a week that has not started (the server says 400) shows the current week instead: skip straight to
    // it when today is known, otherwise ask once more without the week.
    const known = knownToday.current;
    const ahead = Boolean(wanted) && isRealYmd(known) && weekStart(wanted) > weekStart(known);
    let first: Page;
    try {
      first = await read(wanted && !ahead ? weekStart(wanted) : "");
    } catch (failure) {
      if (!wanted || ahead || (failure as { status?: number }).status !== 400) throw failure;
      first = await read("");
    }
    knownToday.current = first.today;
    const end = windowEnd({ today: first.today, end: endParam, week: weekParam }) as string;
    const rest = (windowWeeks(end) as string[]).filter((week) => week !== first.weekStart);
    const pages = [first, ...(await Promise.all(rest.map(read)))];
    if (mine !== ticket.current) return null;
    const next: Win = { end, today: first.today, hidden: Array.isArray(first.hidden) ? first.hidden : [], rows: windowRows(pages, end) as Row[] };
    setWin(next);
    hadWindow.current = true;
    setFailed(false);
    return next;
  }, [asOf, endParam, weekParam]);

  const loadQueue = useCallback(async () => {
    const mine = ++queueSeq.current;
    setQueueFailed(false);
    try {
      const response = await fetch(`/api/finance/transactions?review=1${asOf ? `&asOf=${encodeURIComponent(asOf)}` : ""}`, { cache: "no-store" });
      if (!response.ok) throw new Error("review");
      const body = (await response.json()) as { rows: Row[]; count: number; today?: string };
      if (mine !== queueSeq.current) return;
      if (isRealYmd(body.today || "") && !knownToday.current) knownToday.current = body.today as string;
      setQueue({ rows: body.rows, count: body.count, today: body.today, seq: mine });
      setQueueFailed(false);
    } catch {
      if (mine === queueSeq.current) setQueueFailed(true);
    }
  }, [asOf]);

  useEffect(() => {
    void loadQueue();
  }, [loadQueue]);

  // SD2: opening Sort (the Sort card, a link, or browser Forward) asks for a fresh queue; closing it (Close, Done
  // or browser Back) drops the deck and reloads the queue, and the window when something was saved.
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
      // A window that was never read loads on its own once Sort closes; one already shown is read again.
      if (deckTouched.current && hadWindow.current) void load().catch(() => null);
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
      // Repeats stays hidden; the rest of the screen is unaffected.
    }
  }, [asOf]);

  useEffect(() => {
    void loadBills();
  }, [loadBills]);

  // While Sort is open the deck has its own queue; the window waits until it closes (one budget of 60 reads a minute).
  const deferWindow = review && !win;
  useEffect(() => {
    if (skeletonOn && (hold === "skel" || hold === "error")) return;
    if (deferWindow) return;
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
  }, [load, revision, skeletonOn, hold, deferWindow]);

  // Back and forward change the URL; the field follows unless the change is our own.
  useEffect(() => {
    if (searchQ !== committed.current.trim()) {
      committed.current = searchQ;
      setText(searchQ);
    }
  }, [searchQ]);

  // Typing settles for a moment before the URL (and the search) follow.
  useEffect(() => {
    if (text === committed.current) return;
    const timer = window.setTimeout(() => {
      committed.current = text;
      go((next) => next.set("q", text.trim()), true);
    }, 250);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);

  const searchKey = JSON.stringify([asOf, searchQ, bucketParam]);
  useEffect(() => {
    if (!searchQ) {
      searchTicket.current += 1;
      return;
    }
    const mine = ++searchTicket.current;
    setSearchFailed(false);
    const params = new URLSearchParams();
    if (asOf) params.set("asOf", asOf);
    params.set("q", searchQ);
    if (bucketParam) params.set("bucket", bucketParam);
    fetch(`/api/finance/transactions?${params.toString()}`, { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("search");
        const body = (await response.json()) as { total: number; rows: Row[] };
        if (mine === searchTicket.current) setFound({ key: searchKey, total: body.total, rows: body.rows });
      })
      .catch(() => {
        if (mine === searchTicket.current) setSearchFailed(true);
      });
  }, [asOf, searchQ, bucketParam, searchKey, searchRevision]);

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
  const withBill = (row: Row) => {
    const bill = billFor.get(row.id);
    return bill ? { ...row, recurring: cadence(bill.recurrence) } : row;
  };
  const rows = (win?.rows || []).map(withBill);
  const current = found && found.key === searchKey ? found : null;
  const foundRows = (current?.rows || []).map(withBill);
  const selected =
    rows.find((row) => row.id === selectedId) ||
    foundRows.find((row) => row.id === selectedId) ||
    (review ? queue?.rows.find((row) => row.id === selectedId) : undefined) ||
    null;
  // Edit from the deck opens the sheet on a row that may be outside the window; saving it keeps the card.
  const fixing = review && Boolean(selected) && Boolean(deck && deck.order.includes(selectedId));

  // A row's sheet starts from the row as saved. Moving to another row starts over; closing drops the draft.
  useEffect(() => {
    if (!selectedId) {
      if (draftFor) setDraftFor("");
      setMode((now) => (now === "recur" ? "" : now));
      return;
    }
    if (selected && draftFor !== selectedId) {
      setDraft(draftFrom(selected));
      setDraftFor(selectedId);
      setError("");
      setMode((now) => (now === "add" ? now : ""));
      idem.current = "";
    }
  }, [selectedId, selected, draftFor]);

  useEffect(() => {
    setResetting(false);
    setResetError("");
    setStopping(false);
  }, [selectedId]);

  // Old links: ?edit=<id> (a bucket's transaction list) opens that row's sheet; ?add=1 opens Add. Once.
  useEffect(() => {
    if (!win || opened.current) return;
    opened.current = true;
    const edit = search.get("edit");
    const add = search.get("add");
    if (!edit && add !== "1") return;
    const row = edit ? win.rows.find((item) => item.id === edit) : undefined;
    go((next) => {
      next.delete("edit");
      next.delete("add");
      if (row) next.set("txn", row.id);
    }, true);
    if (!row && add === "1") openAdd();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [win]);

  // The URL holds the window, the filters and the open row. Native history keeps it in the browser: no server
  // round trip, and a row still opens while offline.
  function go(patch: (next: URLSearchParams) => void, replace = false) {
    const href = hrefWith(new URLSearchParams(window.location.search), patch);
    if (replace) window.history.replaceState(null, "", href);
    else window.history.pushState(null, "", href);
  }

  function stepWindow(target: string) {
    go((next) => {
      next.delete("week");
      next.delete("day");
      next.delete("txn");
      if (target) next.set("end", target);
      else next.delete("end");
    });
  }

  function pickDay(date: string) {
    go((next) => next.set("day", date), true);
  }

  function pickBucketChip(slug: string) {
    go((next) => next.set("bucket", slug), true);
  }

  function clearFilters() {
    committed.current = "";
    setText("");
    go((next) => {
      next.delete("q");
      next.delete("bucket");
      next.delete("day");
      next.delete("kind");
    }, true);
  }

  function retry() {
    setFailed(false);
    if (!win) restart();
    setRevision((value) => value + 1);
  }

  function visibleBuckets(keep = "") {
    return buckets.filter((item) => !item.hidden || item.slug === keep);
  }

  function openAdd() {
    if (offline) return;
    const list = visibleBuckets();
    const fallback = list.some((item) => item.slug === "dining-out") ? "dining-out" : list[0]?.slug || "";
    idem.current = "";
    setDraft({ ...BLANK, date: win?.today || "", category: fallback });
    setError("");
    if (selectedId) go((next) => next.delete("txn"), true);
    setMode("add");
  }

  function openRow(row: Row) {
    if (mode === "add") setMode("");
    go((next) => next.set("txn", row.id), Boolean(selectedId));
  }

  // Repeats: a bill seeded from the row (name, amount, the next date on the row's day, the row's account when
  // Bills can pay from it). Joe confirms; nothing is written until Save.
  function openRecur() {
    if (!selected || panelOffline) return;
    const today = win?.today || "";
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
    setRecur((now) => {
      const next = { ...now, ...partial };
      // A new cadence moves the suggested date to match, from the row's own date.
      if (partial.recurrence && selected) next.dueDate = nextAutopay({ dueDate: selected.date, recurrence: partial.recurrence }, win?.today || "") || now.dueDate;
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
      idem.current = "";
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

  // Cancel changes nothing: the draft goes with the sheet.
  function closeSheet() {
    // A save in flight holds the sheet (scrim, Escape and X wait), so it can't later close another row's sheet.
    if (savingRef.current) return;
    setMode("");
    setError("");
    setResetting(false);
    setStopping(false);
    setDraftFor("");
    if (selectedId) go((next) => next.delete("txn"), true);
  }

  function markBusy(on: boolean) {
    reviewBusyRef.current = on;
    setReviewBusy(on);
  }

  const deckKeep = useCallback(async (row: DeckRow): Promise<boolean> => {
    const now = deckRef.current;
    if (reviewBusyRef.current || !now || !now.order.includes(row.id)) return false;
    const bucket = bucketFor(now, now.rows[row.id] || row) as string | null;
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
      setDeck((latest) => (latest ? (keepCard(latest, row.id, Date.now(), { bucket }) as Deck) : latest));
      return true;
    } catch {
      setReviewError("Couldn’t save. Nothing changed.");
      return false;
    } finally {
      markBusy(false);
    }
  }, []);

  const deckLater = useCallback((row: DeckRow) => {
    setReviewError("");
    setDeck((now) => (now ? (laterCard(now, row.id, Date.now()) as Deck) : now));
  }, []);

  const deckPick = useCallback((row: DeckRow, slug: string) => {
    setDeck((now) => (now ? (pickBucket(now, row.id, slug) as Deck) : now));
  }, []);

  const deckEdit = useCallback(
    (row: DeckRow) => {
      if (panelOffline) return;
      const full = queue?.rows.find((item) => item.id === row.id) || (row as unknown as Row);
      setDraft(draftFrom({ ...full, ...row } as Row));
      setDraftFor(row.id);
      setError("");
      setMode("");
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
      setDeck((now) => (now ? (undoEntry(now, entry) as Deck) : now));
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
    setDraft((now) => ({ ...now, ...partial }));
    setError("");
  }

  const editing = mode !== "add" && selected && draftFor === selected.id ? selected : null;
  const today = win?.today || queue?.today || "";
  const amountCents = parseAmount(draft.amount);
  const nextPayee = draft.payee.trim().replace(/\s+/g, " ");
  const nextCategory = spends(draft.kind) ? draft.category || null : null;
  const nextTags = tagList(draft.tags);
  const nextNote = draft.note.trim();
  const coreChanged =
    Boolean(editing) &&
    (nextPayee !== editing?.payee || amountCents !== Math.abs(editing?.amountCents || 0) || draft.date !== editing?.date || draft.kind !== editing?.type || nextCategory !== (editing?.category || null));
  const notesChanged = Boolean(editing) && (nextNote !== (editing?.note || "") || nextTags.join("\n") !== (editing?.tags || []).join("\n"));
  const excludedChanged = Boolean(editing) && draft.excluded !== (editing?.excluded === true);
  // Saving counts as sorting: an unsorted row (the deck's rule, last 30 days) can be saved as it is, which marks it
  // sorted. Older Ledger rows are not in the deck, so saving one never sends reviewed.
  const sorting = Boolean(editing) && (fixing || isUnsorted(editing, today));
  const canSave = !saving && !panelOffline && (mode === "add" || coreChanged || notesChanged || excludedChanged || sorting);
  const saveLabel = saving ? "Saving…" : editing?.source === "ledger" && coreChanged ? "Save correction" : "Save";

  async function save(event?: FormEvent) {
    event?.preventDefault();
    if (savingRef.current || !canSave) return;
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
    const row = mode === "add" ? null : editing;
    if (mode !== "add" && !row) return;
    const core = { payee: nextPayee, amountCents, date: draft.date, type: draft.kind, category: nextCategory };
    // On an edit, send the core fields only when one changed, so a note or tags edit is never a correction.
    const payload = row
      ? { ...(coreChanged ? core : {}), ...(notesChanged ? { note: nextNote, tags: nextTags } : {}), ...(excludedChanged ? { excluded: draft.excluded } : {}), ...(sorting ? { reviewed: true } : {}) }
      : core;
    savingRef.current = true;
    setSaving(true);
    setError("");
    try {
      if (!idem.current) idem.current = crypto.randomUUID();
      const response = await fetch(row ? `/api/finance/transactions/${row.id}` : "/api/finance/transactions", {
        method: row ? "PATCH" : "POST",
        headers: { "content-type": "application/json", ...(row ? {} : { "idempotency-key": idem.current }) },
        body: JSON.stringify(payload),
      });
      const body = (await response.json().catch(() => ({}))) as { detail?: string; field?: string; id?: string };
      if (!response.ok) {
        // A failed save keeps the sheet and the draft; nothing on the list moved.
        setError(body.detail || "Couldn’t save. Nothing changed.");
        if (body.field === "payee") document.getElementById("txn-payee")?.focus();
        if (body.field === "amount") document.getElementById("txn-amount")?.focus();
        return;
      }
      const fresh = await load().catch(() => null);
      if (searchQ) setSearchRevision((value) => value + 1);
      if (fixing && row) {
        // An edited card counts as kept; Undo brings it back (the edit itself stays), so the deck holds the saved row.
        const saved = (body.id === row.id ? body : fresh?.rows.find((item) => item.id === row.id)) as DeckRow | undefined;
        deckTouched.current = true;
        setDeck((now) => (now ? (keepCard(now, row.id, Date.now(), { bucket: nextCategory, edited: true, row: saved }) as Deck) : now));
      } else if (sorting) {
        void loadQueue();
      }
      idem.current = "";
      // Close only the sheet this save was for: Joe may have opened another row while it ran.
      const still = row ? selectedRef.current === row.id : !selectedRef.current;
      if (still) {
        setMode("");
        setDraftFor("");
        if (row) go((next) => next.delete("txn"), true);
      }
    } catch {
      setError("Couldn’t save. Nothing changed.");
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
      if (searchQ) setSearchRevision((value) => value + 1);
      // The sheet starts again from the row as Ledger has it.
      setDraftFor("");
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

  const hidden = new Set(win?.hidden || []);
  const colors = bucketColors(buckets.map((item) => item.slug)) as Record<string, string>;
  const colorOf = (slug: string | null) => `var(--data-${(slug && colors[slug]) || "slate"})`;
  const looks = (row: Row) => {
    if (row.type === "income") return { icon: "income", color: "var(--gain)" };
    if (row.type === "transfer") return { icon: "swipe", color: "var(--data-slate)" };
    return row.category ? { icon: bucketIcon(row.category), color: colorOf(row.category) } : { icon: "list", color: "var(--data-slate)" };
  };
  // The row's one line: what it is, a question mark while it is a guess, then Excluded, Monthly, Corrected.
  const subOf = (row: Row) => {
    const parts = txnLine(row, hidden).split(" · ");
    if (isUnsorted(row, today)) parts[0] = `${parts[0]}?`;
    return parts.join(" · ");
  };

  const dates = win ? (windowDates(win.end) as string[]) : [];
  const day = dates.includes(dayParam) ? dayParam : "";
  const bucket = bucketParam;
  const chart = win ? (weekBars(win.rows, win.end, hidden) as { bars: WeekBar[]; totalCents: number; totalDollars: number }) : null;
  const picked = chart && day ? chart.bars.find((bar) => bar.date === day) || null : null;
  const figureDollars = picked ? picked.dollars : chart?.totalDollars || 0;
  const filters = { day, bucket, q: searchQ };
  const anyFilter = filtersOn(filters) as boolean;
  const searching = Boolean(searchQ);
  const searchState = !searching ? "idle" : searchFailed ? "error" : !current ? "loading" : current.rows.length ? "results" : "empty";
  // A search already comes back narrowed to the bucket (across all time); only the day is applied here.
  const listed = filterRows(searching ? foundRows : rows, searching ? { day } : { day, bucket }) as Row[];
  const groups = groupByDay(listed, hidden, today) as { date: string; rows: Row[]; spentCents: number; inCents: number; unsorted: number }[];
  const names = Object.fromEntries(dates.map((date) => [date, dayLabel(date, win?.today || "")]));
  const chipBuckets = visibleBuckets(bucket);
  const showUncategorized = bucket === "uncategorized" || rows.some((row) => spends(row.type) && !row.category);
  const fan = queue ? (sortFan(queue.rows) as string[]).map((slug) => (slug === "income" ? { icon: "income", color: "var(--gain)" } : slug === "uncategorized" ? { icon: "list", color: "var(--data-slate)" } : { icon: bucketIcon(slug), color: colorOf(slug) })) : [];
  const showBody = Boolean(win) && !bones && !showError && !showEmptyHold;
  // The arrows step from the window the URL asks for, so a step whose read failed can still be stepped past.
  const wantEnd = win ? ((windowEnd({ today: win.today, end: endParam, week: weekParam }) as string) || win.end) : "";
  const later = win ? (laterEnd(wantEnd, win.today) as string) : "";
  const isLatest = Boolean(win) && wantEnd === win?.today;

  const selectedBill = selected ? billFor.get(selected.id) || null : null;
  const sheetOpen = mode === "add" || Boolean(selectedId);

  const bars = chart ? (
    <section className="rounded-card bg-surface px-4 pb-3 pt-4 shadow-raised" data-headline="transactions" data-spent={chart.totalCents} data-count={rows.length} data-figure={picked ? picked.cents : chart.totalCents} aria-label="Spending">
      <div className="flex items-center justify-between gap-2">
        <p className="min-w-0 truncate text-muted" data-window-label="">
          {picked ? names[picked.date] : windowLabel(win?.end, win?.today)}
        </p>
        <div className="-my-2 -mr-2 flex shrink-0" data-week-nav="true">
          <button type="button" aria-label="Earlier days" className="ds-focus grid h-11 w-11 place-items-center rounded-pill text-muted-strong" onClick={() => win && stepWindow(earlierEnd(wantEnd) as string)}>
            <Icon name="back" size={18} />
          </button>
          <button type="button" aria-label={isLatest ? "Later days, unavailable" : "Later days"} disabled={isLatest} className="ds-focus grid h-11 w-11 place-items-center rounded-pill text-muted-strong disabled:opacity-30" onClick={() => stepWindow(later)}>
            <Icon name="chevron" size={18} />
          </button>
        </div>
      </div>
      <p className="mb-2.5 mt-0.5 whitespace-nowrap text-[48px] font-semibold leading-[50px] tracking-[-0.05em] tabular-nums" data-figure-dollars={figureDollars}>
        <Money value={figureDollars} />
      </p>
      <WeekBars bars={chart.bars} sel={day} onSel={pickDay} names={names} />
    </section>
  ) : null;

  const searchField = (
    <label className="ds-field" data-raised="" htmlFor="txn-search">
      <Icon name="search" size={20} />
      <input
        id="txn-search"
        type="search"
        value={text}
        aria-label="Search transactions"
        placeholder="Search"
        enterKeyHint="search"
        autoComplete="off"
        autoCapitalize="none"
        maxLength={80}
        disabled={offline}
        data-search-input=""
        onChange={(event) => setText(event.target.value)}
      />
      {text ? (
        <button
          type="button"
          aria-label="Clear search"
          data-search-clear=""
          className="ds-focus grid h-11 w-11 shrink-0 place-items-center rounded-pill"
          onClick={() => {
            committed.current = "";
            setText("");
            go((next) => next.delete("q"), true);
          }}
        >
          <Icon name="close" size={18} />
        </button>
      ) : null}
    </label>
  );

  const chips = (
    <div className="ds-chips" role="group" aria-label="Filter" data-chips="">
      {anyFilter ? (
        <button type="button" className={PICK} data-pill="" data-chip="clear" aria-label="Clear filters" onClick={clearFilters}>
          <Icon name="close" size={16} />
          Clear
        </button>
      ) : null}
      <button type="button" className={PICK} data-pill="" data-chip="all" aria-pressed={!bucket} onClick={() => pickBucketChip("")}>
        All
      </button>
      {chipBuckets.map((item) => (
        <button
          key={item.slug}
          type="button"
          className={PICK}
          data-pill=""
          data-chip={item.slug}
          aria-pressed={bucket === item.slug}
          onClick={() => pickBucketChip(bucket === item.slug ? "" : item.slug)}
          style={{ "--c": colorOf(item.slug) } as CSSProperties}
        >
          <Icon name={bucketIcon(item.slug)} size={18} />
          {item.name}
        </button>
      ))}
      {showUncategorized ? (
        <button type="button" className={PICK} data-pill="" data-chip="uncategorized" aria-pressed={bucket === "uncategorized"} onClick={() => pickBucketChip(bucket === "uncategorized" ? "" : "uncategorized")}>
          <Icon name="list" size={18} />
          Uncategorized
        </button>
      ) : null}
    </div>
  );

  const list = (
    <div data-search={searchState} data-results={searching ? current?.total ?? "" : undefined}>
      {searchState === "loading" ? (
        <p className="py-10 text-center text-muted" role="status" aria-busy="true">
          Searching…
        </p>
      ) : searchState === "error" ? (
        <div data-state="error">
          <Notice tone="warn" icon="alert" title="Search didn’t load" body="Your data is safe." action="Retry" onAction={() => setSearchRevision((value) => value + 1)} />
        </div>
      ) : !searching && !rows.length && !anyFilter ? (
        <div data-state="empty">
          <Notice icon="list" title={isLatest ? "Nothing in the last 7 days" : "Nothing these 7 days"} body="Ledger rows land here as they come in." />
        </div>
      ) : !groups.length ? (
        <div data-state="empty">
          <Notice icon="search" title="No matches" body={searching ? "Nothing you’ve spent fits." : isLatest ? "Nothing in the last 7 days fits." : "Nothing these 7 days fits."} action="Clear filters" onAction={clearFilters} />
        </div>
      ) : (
        <div className="space-y-1" data-list="">
          {searching && current && current.total > current.rows.length ? (
            <p className="text-meta text-muted" data-search-count="">
              {day ? `${listed.length} from the newest ${current.rows.length} of ${current.total}` : `Newest ${current.rows.length} of ${current.total}`}
            </p>
          ) : null}
          {groups.map((group) => (
            <section key={group.date} data-day={group.date} data-day-cents={group.spentCents}>
              <div className="flex min-h-tap items-center justify-between gap-3">
                <h3 className="text-section font-semibold">{dayLabel(group.date, win?.today || "")}</h3>
                <span className="font-medium tabular-nums text-muted-strong">{money(group.spentCents)}</span>
              </div>
              <div className="rounded-card bg-surface px-4 py-1 shadow-raised">
                {group.rows.map((row) => {
                  const look = looks(row);
                  const unsorted = isUnsorted(row, today);
                  const quiet = row.excluded === true || Boolean(row.category && hidden.has(row.category));
                  return (
                    <ListRow
                      key={row.id}
                      title={row.payee}
                      label={row.payee}
                      icon={look.icon}
                      color={look.color}
                      ask={unsorted}
                      sub={subOf(row)}
                      value={rowAmount(row)}
                      valueClass={row.amountCents > 0 ? "gain" : undefined}
                      muted={quiet}
                      onClick={() => openRow(row)}
                      data={{
                        "data-txn": row.id,
                        "data-unsorted": unsorted ? "true" : "false",
                        "data-excluded": quiet ? "true" : "false",
                        ...(row.id === selectedId ? { "data-current": "true" } : {}),
                      }}
                    />
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );

  const offlineNote = panelOffline ? (
    <p role="status" data-state="offline" className="mt-3 flex items-center gap-2 rounded-[14px] bg-well px-4 py-3 font-medium">
      <Icon name="offline" size={18} />
      Can’t edit offline
    </p>
  ) : null;

  const errorLine = error ? (
    <p className="mb-2 flex items-center gap-1.5 font-medium text-warn" role="alert">
      <Icon name="alert" size={18} />
      {error}
    </p>
  ) : null;

  const kindValue = (KINDS.find((label) => label.toLowerCase() === draft.kind) || "Expense") as KindLabel;

  // Kind and bucket: the two things a row most often needs. The bucket picks sit three across.
  const kindAndBucket = (
    <>
      <Segmented label="Kind" options={KINDS} value={kindValue} onChange={(label) => change({ kind: label.toLowerCase() })} />
      {spends(draft.kind) ? (
        <section className="mt-5">
          <h3 className="mb-2 text-section font-semibold">Bucket</h3>
          <div className="ds-dock" role="group" aria-label="Bucket" data-sheet-buckets="">
            {visibleBuckets(draft.category).map((item) => (
              <button
                key={item.slug}
                type="button"
                className={PICK}
                aria-pressed={draft.category === item.slug}
                aria-label={item.name}
                title={item.name}
                data-sheet-bucket={item.slug}
                disabled={panelOffline}
                onClick={() => change({ category: item.slug })}
                style={{ "--c": colorOf(item.slug) } as CSSProperties}
              >
                <Icon name={bucketIcon(item.slug)} size={16} />
                <span className="truncate">{item.name}</span>
              </button>
            ))}
            <button type="button" className={PICK} aria-pressed={!draft.category} aria-label="Uncategorized" data-sheet-bucket="" disabled={panelOffline} onClick={() => change({ category: "" })}>
              <Icon name="list" size={16} />
              <span className="truncate">None</span>
            </button>
          </div>
        </section>
      ) : null}
    </>
  );

  const nameAmountDate = (
    <>
      <label className="block text-meta text-muted-strong" htmlFor="txn-payee">
        Name
        <input id="txn-payee" value={draft.payee} disabled={panelOffline} data-autofocus={mode === "add" ? "true" : undefined} maxLength={80} inputMode="text" enterKeyHint="next" autoComplete="off" className={FIELD} onChange={(event) => change({ payee: event.target.value })} />
      </label>
      <div className="flex gap-3">
        <label className="block min-w-0 flex-1 text-meta text-muted-strong" htmlFor="txn-amount">
          Amount
          <input id="txn-amount" inputMode="decimal" enterKeyHint="next" autoComplete="off" value={draft.amount} disabled={panelOffline} className={`${FIELD} tabular-nums`} onChange={(event) => change({ amount: event.target.value })} />
        </label>
        <label className="block min-w-0 flex-1 text-meta text-muted-strong" htmlFor="txn-date">
          Date
          <input id="txn-date" type="date" enterKeyHint="done" value={draft.date} disabled={panelOffline} className={FIELD} onChange={(event) => change({ date: event.target.value })} />
        </label>
      </div>
    </>
  );

  const switchRow = (label: string, on: boolean, onToggle: () => void, line: ReactNode, attrs: Record<string, string>) => (
    <div className="flex min-h-row items-center gap-3 border-t border-line py-2 first:border-t-transparent" {...attrs}>
      <span className="min-w-0 flex-1">
        <span className="block font-medium">{label}</span>
        {line}
      </span>
      <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={panelOffline} className="ds-switch ds-focus" onClick={onToggle} />
    </div>
  );

  const editBody = editing ? (
    <form id="txn-form" onSubmit={(event) => void save(event)} data-edit="edit" data-txn-detail={editing.id}>
      <div className="mb-4">
        <p className="mb-1 text-section font-semibold" data-sheet-payee="">
          {editing.payee}
        </p>
        <p className="text-muted">
          {dayLabel(editing.date)}
          {editing.accountMask && /^\d{4}$/.test(editing.accountMask) ? <span className="tabular-nums">{`, •••• ${editing.accountMask}`}</span> : null}
        </p>
        <Link href={historyHref(editing.payee, asOf)} data-txn-action="history" className="ds-focus -mb-2 inline-flex min-h-11 items-center font-medium text-accent">
          History for {editing.payee}
        </Link>
      </div>
      {kindAndBucket}
      <div className="mt-4">
        {bills && spends(editing.type)
          ? switchRow(
              "Repeats",
              Boolean(selectedBill),
              () => {
                if (selectedBill) {
                  setResetError("");
                  setStopping(true);
                } else openRecur();
              },
              selectedBill ? (
                <span className="block text-meta text-muted" data-recurring-line="">
                  {cadence(selectedBill.recurrence)} · next autopay {billDay(nextAutopay(selectedBill, win?.today || "") || selectedBill.dueDate, win?.today || "")}
                </span>
              ) : null,
              { "data-recurring": selectedBill ? "on" : "off" },
            )
          : null}
        {spends(draft.kind) ? switchRow("Leave out of spending", draft.excluded, () => change({ excluded: !draft.excluded }), null, { "data-txn-exclude": draft.excluded ? "on" : "off" }) : null}
      </div>
      <div className="mt-3 space-y-2">
        <label className="ds-field" htmlFor="txn-note">
          <Icon name="pencil" size={20} />
          <textarea id="txn-note" value={draft.note} rows={1} maxLength={500} placeholder="Add a note" aria-label="Note" disabled={panelOffline} onChange={(event) => change({ note: event.target.value })} />
        </label>
        <label className="ds-field" htmlFor="txn-tags">
          <Icon name="hash" size={20} />
          <input id="txn-tags" value={draft.tags} placeholder="Tags, with commas" aria-label="Tags" enterKeyHint="done" autoComplete="off" autoCapitalize="none" disabled={panelOffline} onChange={(event) => change({ tags: event.target.value })} />
        </label>
      </div>
      <section className="mt-6 space-y-4" data-txn-details="">
        <h3 className="text-section font-semibold">Details</h3>
        {nameAmountDate}
      </section>
      {editing.original ? (
        <section className="mt-6" data-ledger={hasConflict(editing) ? "conflict" : "corrected"}>
          <h3 className="text-section font-semibold">From Ledger</h3>
          <dl className="mt-1">
            <div className="flex min-h-11 items-center justify-between gap-3 py-2">
              <dt className="text-muted">Original from Ledger</dt>
              <dd className="text-right font-medium tabular-nums">{ledgerLine(editing.original)}</dd>
            </div>
            {editing.correction ? (
              <div className="flex min-h-11 items-center justify-between gap-3 border-t border-line py-2">
                <dt className="text-muted">Your correction</dt>
                <dd className="text-right font-medium tabular-nums">{ledgerLine(editing.correction)}</dd>
              </div>
            ) : null}
            {hasConflict(editing) ? (
              <div className="flex min-h-11 items-center justify-between gap-3 border-t border-line py-2">
                <dt className="text-muted">Latest Ledger import</dt>
                <dd className="text-right font-medium tabular-nums">{ledgerLine(editing.latest)}</dd>
              </div>
            ) : null}
          </dl>
          {hasConflict(editing) ? (
            <button type="button" disabled={panelOffline} className="ds-focus mt-1 inline-flex min-h-11 items-center font-medium text-accent disabled:opacity-40" onClick={() => { setResetError(""); setResetting(true); }}>
              Reset to Ledger…
            </button>
          ) : null}
        </section>
      ) : null}
      {offlineNote}
    </form>
  ) : null;

  const addBody = (
    <form id="txn-form" onSubmit={(event) => void save(event)} data-edit="add" className="space-y-5 pt-1">
      {nameAmountDate}
      {kindAndBucket}
      {offlineNote}
    </form>
  );

  // Repeats: the bill Bills will list, seeded from the row. Name, amount, how often, the next autopay, and the
  // account it is paid from (Bills' own rule: a cash account, not a card or a loan).
  const recurBody = (
    <form id="txn-recur-form" data-recur="" onSubmit={(event) => void saveRecur(event)} className="space-y-5 pt-1">
      <label className="block text-meta text-muted-strong" htmlFor="recur-name">
        Name
        <input id="recur-name" value={recur.name} maxLength={80} disabled={panelOffline} autoComplete="off" className={FIELD} onChange={(event) => changeRecur({ name: event.target.value })} />
      </label>
      <div className="flex gap-3">
        <label className="block min-w-0 flex-1 text-meta text-muted-strong" htmlFor="recur-amount">
          Amount
          <input id="recur-amount" inputMode="decimal" autoComplete="off" value={recur.amount} disabled={panelOffline} className={`${FIELD} tabular-nums`} onChange={(event) => changeRecur({ amount: event.target.value })} />
        </label>
        <label className="block min-w-0 flex-1 text-meta text-muted-strong" htmlFor="recur-date">
          Next autopay
          <input id="recur-date" type="date" value={recur.dueDate} disabled={panelOffline} className={FIELD} onChange={(event) => changeRecur({ dueDate: event.target.value })} />
        </label>
      </div>
      <Segmented label="How often" options={RECURRENCES.map(([, label]) => label)} value={(RECURRENCES.find(([value]) => value === recur.recurrence) || RECURRENCES[1])[1]} onChange={(label) => changeRecur({ recurrence: (RECURRENCES.find(([, name]) => name === label) || RECURRENCES[1])[0] })} />
      <div>
        <h3 className="mb-2 text-section font-semibold">Paid from</h3>
        {payFrom.length ? (
          <div className="ds-dock" role="group" aria-label="Paid from">
            {payFrom.map((account) => (
              <button key={account.id} type="button" className={PICK} aria-pressed={recur.accountId === account.id} onClick={() => changeRecur({ accountId: account.id })}>
                <span className="truncate">{account.name}</span>
              </button>
            ))}
          </div>
        ) : (
          <p className="text-muted">Add a checking or savings account on Accounts first.</p>
        )}
      </div>
      {offlineNote}
    </form>
  );

  let sheetTitle = "Add expense or income";
  let sheetBody: ReactNode = addBody;
  let sheetForm = "txn-form";
  let sheetSave = canSave;
  let sheetLabel = saveLabel;
  if (mode !== "add") {
    if (mode === "recur" && selected) {
      sheetTitle = "Repeats";
      sheetBody = recurBody;
      sheetForm = "txn-recur-form";
      sheetSave = !saving && !panelOffline;
      sheetLabel = saving ? "Saving…" : "Save";
    } else {
      sheetTitle = selected?.payee || "Transaction";
      sheetForm = "txn-form";
      sheetBody =
        overlayHold === "error" || (!win && failed && !selected) ? (
          <div data-state="error">
            <Notice tone="warn" icon="alert" title="Didn’t load" body="Your data is safe." action="Retry" onAction={retry} />
          </div>
        ) : overlayHold === "skel" || (!win && !selected) ? (
          <div data-skeleton="transaction" aria-busy="true">
            <TextLine height={24} width={120} />
            <TextLine height={12} width={160} className="mt-3" />
          </div>
        ) : editBody ? (
          editBody
        ) : selected ? (
          <div data-skeleton="transaction" aria-busy="true">
            <TextLine height={24} width={120} />
          </div>
        ) : (
          <p className="py-16 text-center text-muted">That transaction is not here.</p>
        );
    }
  }

  const sheet = sheetOpen ? (
    <TxnSheet
      title={sheetTitle}
      big={mode !== "recur" && mode !== "add" && editing ? rowAmount(editing) : ""}
      gain={Boolean(editing && editing.amountCents > 0)}
      onClose={closeSheet}
      onBack={mode === "recur" ? () => { setMode(""); setError(""); } : undefined}
      confirming={resetting || stopping}
      foot={
        mode === "add" || mode === "recur" || editing ? (
          <>
            {errorLine}
            <button type="submit" form={sheetForm} disabled={!sheetSave} data-txn-save="" className="ds-focus inline-flex min-h-[56px] w-full items-center justify-center rounded-pill bg-brand text-[17px] font-semibold text-on-brand disabled:opacity-40">
              {sheetLabel}
            </button>
          </>
        ) : null
      }
    >
      {sheetBody}
    </TxnSheet>
  ) : null;

  return (
    <main
      className="finance-type relative mx-auto w-full min-w-0 max-w-[1080px] font-outfit text-ink"
      data-ready={showError ? "error" : win && !bones ? "true" : undefined}
      data-transactions={showError ? "error" : bones ? "skeleton" : !win ? "loading" : rows.length ? "list" : "empty"}
      data-layout={wide ? "panel" : "sheet"}
    >
      <header className="relative flex items-center justify-between gap-2 px-5 pb-1 pt-2">
        {skeletonOn && refreshing && win ? <RefreshBar /> : null}
        <p className="min-w-0 text-meta text-muted">
          <Wordmark />
        </p>
        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-label="Add expense or income"
            disabled={offline || !win}
            onClick={openAdd}
            className="ds-focus grid h-11 w-11 place-items-center rounded-pill text-ink transition-opacity duration-base ease-fade disabled:opacity-40"
          >
            <Icon name="plus" size={22} />
          </button>
          <SettingsLink />
        </div>
      </header>
      <h1 className="sr-only">Activity</h1>
      <FinanceTabs />
      {review ? (
        <div className="px-5 pb-10 lg:max-w-[600px]">
          <SortDeck
            deck={deck}
            loaded={Boolean(queue)}
            failed={queueFailed && !deck}
            busy={reviewBusy}
            error={reviewError}
            paused={mode === "add" || Boolean(selectedId)}
            offline={offline}
            buckets={buckets}
            today={queue?.today || win?.today || ""}
            onKeep={deckKeep}
            onLater={deckLater}
            onPick={deckPick}
            onUndo={() => void deckUndo()}
            onEdit={deckEdit}
            onRetry={() => void loadQueue()}
            onClose={leaveReview}
          />
        </div>
      ) : (
        <>
          {bones ? <TransactionsSkeleton /> : null}
          {showError ? (
            <div className="reveal px-5 pb-10 lg:max-w-[600px]" data-state="error">
              <Notice tone="warn" icon="alert" title="Activity didn’t load" body="Your data is safe. Try again in a moment." action="Retry" onAction={retry} />
            </div>
          ) : null}
          {showEmptyHold ? (
            <div className="px-5 pb-10 lg:max-w-[600px]" data-state="empty">
              <Notice icon="list" title="Nothing in the last 7 days" body="Ledger rows land here as they come in." />
            </div>
          ) : null}
          {!win && !skeletonOn && !failed ? <p className="px-5 py-8 text-muted">Loading…</p> : null}
          {showBody && win ? (
            <div className="reveal px-5 pb-10 lg:grid lg:grid-cols-[380px_minmax(0,1fr)] lg:items-start lg:gap-6" data-reveal="transactions" data-end={win.end} data-week={weekStart(win.end)}>
              <div className="space-y-3 lg:sticky lg:top-3">
                {offline ? (
                  <p role="status" data-state="offline" className="flex min-h-tap items-center gap-3 rounded-card bg-surface px-4 py-3 font-medium shadow-raised">
                    <Icon name="offline" />
                    Can’t edit offline
                  </p>
                ) : null}
                {failed && !offline ? (
                  <div data-state="error" data-step-error="">
                    <Notice tone="warn" icon="alert" title="Those days didn’t load" body="Your data is safe." action="Retry" onAction={retry} />
                  </div>
                ) : null}
                {bars}
                {queue && queue.count > 0 ? <SortCard count={queue.count} fan={fan} onOpen={() => go((next) => next.set("review", "1"))} /> : null}
              </div>
              <div className="mt-3 min-w-0 space-y-3 lg:mt-0">
                {searchField}
                {chips}
                {list}
                <ExportCsv offline={offline} />
              </div>
            </div>
          ) : null}
        </>
      )}
      {sheet}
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

/**
 * The transaction sheet (design system Sheet): it rises from the bottom on a phone and slides in from the right on
 * desktop. Tapping outside or Escape closes it and changes nothing; Tab stays inside. The amount leads, big.
 */
function TxnSheet({
  title,
  big,
  gain,
  onClose,
  onBack,
  confirming,
  foot,
  children,
}: {
  title: string;
  big: string;
  gain: boolean;
  onClose: () => void;
  onBack?: () => void;
  confirming: boolean;
  foot: ReactNode;
  children: ReactNode;
}) {
  const sheetRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const backRef = useRef(onBack);
  backRef.current = onBack;
  const confirmingRef = useRef(confirming);
  confirmingRef.current = confirming;

  useEffect(() => {
    const node = sheetRef.current;
    const previous = document.activeElement as HTMLElement | null;
    const focusable = () => [...(node?.querySelectorAll<HTMLElement>("button, input, textarea, select, a[href]") ?? [])].filter((el) => !el.hasAttribute("disabled"));
    const preferred = node?.querySelector<HTMLElement>("[data-autofocus]");
    // The sheet takes focus itself unless a field asks for it, so no control shows a ring before Joe reaches for one.
    (preferred || node)?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (confirmingRef.current) return;
      if (event.key === "Escape") {
        event.preventDefault();
        if (backRef.current) backRef.current();
        else closeRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const items = focusable();
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && (document.activeElement === first || document.activeElement === node)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      previous?.focus?.({ preventScroll: true });
    };
  }, []);

  // On a phone the sheet sits above the on-screen keyboard, so the field being typed in stays in view.
  useEffect(() => {
    const node = sheetRef.current;
    const media = window.matchMedia("(min-width: 1024px)");
    if (!node) return;
    const place = () => {
      if (!media.matches) return placeOnVisualViewport(node, 0.92);
      node.style.removeProperty("bottom");
      node.style.removeProperty("height");
      node.style.removeProperty("max-height");
    };
    place();
    const viewport = window.visualViewport;
    const keyboard = overlayKeyboard();
    const previousOverlay = keyboard?.overlaysContent;
    if (keyboard) keyboard.overlaysContent = true;
    viewport?.addEventListener("resize", place);
    viewport?.addEventListener("scroll", place);
    keyboard?.addEventListener("geometrychange", place);
    window.addEventListener("resize", place);
    return () => {
      viewport?.removeEventListener("resize", place);
      viewport?.removeEventListener("scroll", place);
      keyboard?.removeEventListener("geometrychange", place);
      window.removeEventListener("resize", place);
      if (keyboard) keyboard.overlaysContent = previousOverlay ?? false;
    };
  }, []);

  return (
    <div className="fixed inset-0 z-40 font-outfit" data-txn-sheet="">
      <button type="button" className="scrim scrim-enter absolute inset-0 cursor-default" aria-label={`Close ${title}`} tabIndex={-1} onClick={onClose} />
      <div ref={sheetRef} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} className="ds-sheet text-ink outline-none" data-sheet="form">
        <div className="flex min-h-[52px] shrink-0 items-start justify-between gap-3 px-5 pt-3">
          {onBack ? (
            <button type="button" className="ds-focus -ml-2.5 grid h-11 w-11 place-items-center rounded-pill" aria-label="Back" onClick={onBack}>
              <Icon name="back" size={20} />
            </button>
          ) : null}
          {big ? (
            <p className={`min-w-0 whitespace-nowrap text-[56px] font-semibold leading-[56px] tracking-[-0.05em] tabular-nums ${gain ? "text-gain" : ""}`} data-sheet-amount="">
              {big}
            </p>
          ) : (
            <h2 className={`min-w-0 flex-1 truncate pt-2 text-section font-semibold ${onBack ? "text-center" : ""}`}>{title}</h2>
          )}
          <button type="button" className="ds-focus -mr-1 grid h-11 w-11 shrink-0 place-items-center rounded-pill bg-well" aria-label="Close" onClick={onClose}>
            <Icon name="close" size={20} />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-3 pt-3">{children}</div>
        {foot ? <div className="shrink-0 px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-3">{foot}</div> : null}
      </div>
    </div>
  );
}
