"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { FinanceTabs } from "./FinanceTabs";
import { Icon } from "./Icon";
import { useOverlayHolds, useSkeletonHolds } from "./LivePages";
import { ConfirmDialog, OverlayPanel } from "./OverlayPanel";
import { useSkeletonPhase } from "./SkeletonHold";
import { useTabRecall, useTabRemember } from "../lib/use-tab-memory";
import { AccountsSkeleton, LoadError, TextLine } from "./Skeleton";
import { accountUrls, clearAccountWarm, prefetchAccount, warmGet } from "../lib/account-warm.mjs";
import { PayoffPanel } from "./PayoffPanel";
import { accountsView, isDebtType, staleSummary } from "../lib/accounts-view.mjs";
import { focusReturnSelector, readOverlayHold } from "../lib/overlay-motion.mjs";
import { readSkeletonHold } from "../lib/skeleton-gate.mjs";
import { Wordmark } from "./Brand";
import { accountsVerdict, screenToday } from "../lib/verdicts.mjs";

type Account = {
  id: string;
  name: string;
  type: string;
  source: "ledger" | "manual";
  balanceCents: number;
  institution?: string;
  mask?: string;
  hiddenFromNetWorth: boolean;
  groupHidden?: boolean;
  closed?: boolean;
  estimate?: boolean;
  stale: boolean;
  group: string;
  balanceAsOf: string | null;
  updatedAt?: string;
  rateBps?: number;
  minimumCents?: number;
  nextDue?: string;
  termsManual?: string[];
  termsUpdatedAt?: string;
};

type Group = { id: string; name: string; accountIds: string[]; hidden: boolean };

type Snapshot = {
  accountGroups?: Group[];
  netWorthCents: number | null;
  assetsCents: number | null;
  liabilitiesCents: number | null;
  updatedAt: string | null;
  empty?: boolean;
  accounts: Account[];
  /** FR: the first recorded day of balance history, when it is before today. */
  balanceSince?: { date: string; netWorthCents: number; cashCents: number; debtCents: number };
};

type Txn = { id: string; payee: string; amountCents: number; category: string | null; type: string; meta: string };

const TYPES = ["checking", "savings", "credit card", "loan", "brokerage"] as const;
const TYPE_LABEL: Record<string, string> = {
  checking: "Checking",
  savings: "Savings",
  "credit card": "Credit card",
  loan: "Loan",
  brokerage: "Brokerage",
  cash: "Savings",
  investment: "Brokerage",
};
const LOAN_TYPES = new Set(["loan", "installment", "student"]);
const COLLAPSE_AT = 5;

function money(cents: number) {
  const abs = Math.abs(cents);
  const text = (abs / 100).toFixed(2);
  const [whole, frac] = text.split(".");
  return `${cents < 0 ? "−" : ""}$${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${frac}`;
}

function wholeDollars(cents: number) {
  return `${cents < 0 ? "−" : ""}$${Math.trunc(Math.abs(cents) / 100).toLocaleString("en-US")}`;
}

function asOfDate(value: string) {
  return new Intl.DateTimeFormat("en-US", { timeZone: "America/Detroit", month: "short", day: "numeric", year: "numeric" }).format(new Date(value));
}

function shortDate(value: string) {
  return new Intl.DateTimeFormat("en-US", { timeZone: "America/Detroit", month: "short", day: "numeric" }).format(new Date(value));
}

function stamp(value: string) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Detroit",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(value));
}

/** A stored YYYY-MM-DD as a date, kept on the same day in America/Detroit. */
function ymdDate(value: string, withYear = false) {
  return new Intl.DateTimeFormat("en-US", { timeZone: "America/Detroit", month: "short", day: "numeric", ...(withYear ? { year: "numeric" } : {}) }).format(new Date(`${value}T12:00:00Z`));
}

function centsFromInput(value: string) {
  const text = value.trim().replace(/[$,\s]/g, "");
  if (!/^\d+(\.\d{0,2})?$/.test(text)) return null;
  const [whole, frac = ""] = text.split(".");
  const cents = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  if (!Number.isSafeInteger(cents) || cents > 100_000_000) return null;
  return cents;
}

/** An APR typed as 5.25 or 5.25% becomes basis points; null when it is not a rate from 0 to 100 with up to 2 decimals. */
function rateBpsFromInput(value: string) {
  const text = value.trim().replace(/%$/, "").trim();
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(text)) return null;
  const [whole, frac = ""] = text.split(".");
  const bps = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  return bps <= 10_000 ? bps : null;
}

/** A picker label that tells two copies of one account apart. */
function accountLabel(account: Account) {
  const bits = [account.mask ? `··${account.mask}` : "", account.source === "ledger" ? "Ledger" : "Manual"].filter(Boolean);
  return `${account.name} (${bits.join(", ")})`;
}

/** The likeliest home for a duplicate's transactions: another open account of the same type, same last four first. */
function moveGuess(from: Account, accounts: Account[]) {
  const others = accounts.filter((account) => account.id !== from.id && !account.closed && account.type === from.type);
  const sameMask = from.mask ? others.filter((account) => account.mask === from.mask) : [];
  const pick = sameMask.length === 1 ? sameMask[0] : others.length === 1 ? others[0] : null;
  return pick ? pick.id : "";
}

function sourceLine(account: Account) {
  const source = account.source === "ledger" ? "Ledger" : "Manual";
  return account.institution ? `${account.institution} · ${source}` : source;
}

/** A row's one muted line: institution, Ledger or Manual, est., and the as-of date when it matters. Stale stays muted here; one warn line under the headline sums it up. */
function RowNote({ account }: { account: Account }) {
  const parts = [account.institution || "", account.source === "ledger" ? "Ledger" : "Manual"];
  if (account.estimate) parts.push("est.");
  if (account.type === "owed") parts.push(account.nextDue ? `due ${ymdDate(account.nextDue)}` : "no due date");
  if (account.balanceAsOf && (account.stale || LOAN_TYPES.has(account.type))) parts.push(`as of ${asOfDate(account.balanceAsOf)}`);
  return (
    <span className="mt-0.5 block text-meta text-muted">
      {account.stale ? (
        <>
          <span data-stale="true">Stale</span>
          {" · "}
        </>
      ) : null}
      {parts.filter(Boolean).join(" · ")}
    </span>
  );
}

function HideSwitch({ on, disabled, onToggle, label = "Hide from net worth" }: { on: boolean; disabled: boolean; onToggle: () => void; label?: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={onToggle} className="inline-flex min-h-11 min-w-11 items-center justify-end disabled:opacity-40">
      <span className={`relative h-[31px] w-[51px] rounded-full ${on ? "bg-brand" : "bg-subtle-border"}`}>
        <span className={`absolute top-[2px] h-[27px] w-[27px] rounded-full bg-white shadow ${on ? "left-[22px]" : "left-[2px]"}`} />
      </span>
    </button>
  );
}

export function FinanceAccounts({ selectedId = "" }: { selectedId?: string }) {
  const router = useRouter();
  const search = useSearchParams();
  const asOf = search.get("asOf") || "";
  const fromMore = search.get("from") === "more";
  const holdsOn = useSkeletonHolds();
  const hold = readSkeletonHold(search, holdsOn);
  const overlayHold = readOverlayHold(search, useOverlayHolds());
  const [txnId, setTxnId] = useState("");
  const previewEmpty = search.get("view") === "empty" || hold === "empty";
  const previewLink = search.get("link") || "";
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  // XL: the last list (and the open account's rows), kept in memory, so a tab switch back shows it at once and
  // refreshes behind it.
  const memoryKey = `accounts|${asOf}|${selectedId}`;
  const recalled = useTabRecall<{ snapshot: Snapshot; rows: Txn[] }>(memoryKey);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(recalled?.snapshot ?? null);
  const [failed, setFailed] = useState(false);
  const [rows, setRows] = useState<Txn[]>(() => recalled?.rows ?? []);
  const kept = useMemo(() => (snapshot ? { snapshot, rows } : null), [snapshot, rows]);
  useTabRemember(memoryKey, kept, Boolean(kept));
  const [wide, setWide] = useState(false);
  const [tone, setTone] = useState("");
  const [notice, setNotice] = useState("");
  const [hideError, setHideError] = useState("");
  const [mode, setMode] = useState<"" | "add" | "edit" | "terms">("");
  const [confirming, setConfirming] = useState(false);
  // Deleting an account that still has transactions: how many, and the account that takes them.
  const [moveCount, setMoveCount] = useState(0);
  const [moveTo, setMoveTo] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [type, setType] = useState<(typeof TYPES)[number]>("checking");
  const [balance, setBalance] = useState("");
  const [institution, setInstitution] = useState("");
  // SA: the same form adds or edits an owed item (a name, the amount left, an optional due date).
  const [owed, setOwed] = useState(false);
  const [dueDate, setDueDate] = useState("");
  const [tRate, setTRate] = useState("");
  const [tMin, setTMin] = useState("");
  const [tDue, setTDue] = useState("");
  const [tSaving, setTSaving] = useState(false);
  const [tError, setTError] = useState("");
  const [hideDraft, setHideDraft] = useState(false);
  // Account groups (AE): the open group's panel (not in the URL), the group form, and its draft.
  const [groupOpen, setGroupOpen] = useState("");
  // SB: the payoff plans panel (not in the URL), opened from the Debt section.
  const [payoffOpen, setPayoffOpen] = useState(false);
  const [gmode, setGmode] = useState<"" | "new" | "edit">("");
  const [gName, setGName] = useState("");
  const [gPicked, setGPicked] = useState<string[]>([]);
  const [gSaving, setGSaving] = useState(false);
  const [gError, setGError] = useState("");
  const [groupError, setGroupError] = useState("");
  const gFormId = useId();
  const idem = useRef("");
  const savingRef = useRef(false);
  const backTimer = useRef<number | null>(null);
  const confirmRef = useRef<HTMLDivElement>(null);
  const formDomId = useId();
  const termsFormId = useId();
  const blocked = tone === "offline" || tone === "reconnecting" || previewLink === "offline" || previewLink === "reconnecting";

  const query = new URLSearchParams();
  if (asOf) query.set("asOf", asOf);
  if (fromMore) query.set("from", "more");
  const suffix = query.toString() ? `?${query.toString()}` : "";
  const listHref = `/finance/accounts${suffix}`;

  const load = useCallback(async () => {
    const urls = accountUrls(selectedId, asOf);
    const accountsPromise = warmGet(urls.accounts);
    const transactionsPromise = selectedId ? warmGet(urls.transactions).catch(() => ({ rows: [] as Txn[] })) : null;
    const body = (await accountsPromise) as Snapshot;
    const nextRows = transactionsPromise ? (((await transactionsPromise) as { rows?: Txn[] }).rows || []) : [];
    setSnapshot(body);
    setRows(nextRows);
    setFailed(false);
    return body;
  }, [asOf, selectedId]);

  // The shared skeleton gate (lib/skeleton-gate.mjs): nothing for 180ms, then the skeleton for at least 400ms.
  const pending = !snapshot && !failed && hold !== "skel" && hold !== "empty" && hold !== "error";
  const { phase, restart } = useSkeletonPhase(true, hold, pending, Boolean(snapshot) || hold === "empty", failed && !snapshot);
  const bones = hold === "skel" || phase === "skeleton";
  const showList = Boolean(snapshot) && !bones && hold !== "error";

  useEffect(() => {
    const media = window.matchMedia("(min-width: 1024px)");
    const apply = () => setWide(media.matches);
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, []);

  useEffect(() => {
    const y = sessionStorage.getItem("joehub.accounts.scroll");
    if (y) window.scrollTo(0, Number(y));
    if (selectedId) return;
    const back = sessionStorage.getItem("joehub.accounts.return");
    if (!back) return;
    const selector = focusReturnSelector(back);
    const link = selector ? document.querySelector(selector) : null;
    if (link instanceof HTMLElement) link.focus();
    sessionStorage.removeItem("joehub.accounts.return");
  }, [selectedId]);

  useEffect(() => {
    let gone = false;
    if (hold !== "skel") {
      void load().catch(() => {
        if (gone) return;
        // Online, a failed first load ends the skeleton and offers Retry instead of holding it forever.
        if (!navigator.onLine) setTone("offline");
        else setFailed(true);
      });
    }
    return () => {
      gone = true;
    };
  }, [load, hold]);

  useEffect(() => {
    if (!selectedId || snapshot || hold === "empty" || hold === "error") return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      router.push(listHref);
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [selectedId, snapshot, hold, router, listHref]);

  useEffect(() => {
    const refresh = async () => {
      setNotice("");
      setTone("reconnecting");
      try {
        clearAccountWarm();
        await load();
        setNotice("");
        setTone("back");
        if (backTimer.current) window.clearTimeout(backTimer.current);
        backTimer.current = window.setTimeout(() => setTone(""), 3000);
      } catch {
        setTone("offline");
      }
    };
    const onOffline = () => setTone("offline");
    const onOnline = () => void refresh();
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
      if (backTimer.current) window.clearTimeout(backTimer.current);
    };
  }, [load]);

  useEffect(() => {
    if (!mode) return;
    const timer = window.setTimeout(() => document.querySelector<HTMLElement>("[data-autofocus]")?.focus(), 0);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && wide && !confirming) {
        event.preventDefault();
        setMode("");
        setError("");
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("keydown", onKey);
    };
  }, [mode, wide, confirming]);

  useEffect(() => {
    if (!confirming) return;
    const node = confirmRef.current;
    const items = () => [...(node?.querySelectorAll<HTMLElement>("button") ?? [])];
    items()[0]?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        setConfirming(false);
        return;
      }
      if (event.key !== "Tab") return;
      event.stopImmediatePropagation();
      const buttons = items();
      if (buttons.length < 2) return;
      const [first, second] = buttons;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        second.focus();
      } else if (!event.shiftKey && document.activeElement === second) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [confirming]);

  const accounts = snapshot?.accounts ?? [];
  const selected = accounts.find((account) => account.id === selectedId) || null;
  const opening = Boolean(selectedId) && !snapshot && hold !== "empty" && hold !== "error";
  const empty = previewEmpty || Boolean(snapshot && (snapshot.empty || accounts.length === 0));
  const shownTone = previewLink || tone;
  const balanceCents = centsFromInput(balance);
  const balanceOk = balanceCents != null && (!owed || balanceCents > 0);
  const canSave = name.trim().length > 0 && balanceOk && !saving && !blocked;
  const panelOffline = overlayHold === "offline" || blocked;
  const groupList = snapshot?.accountGroups ?? [];
  const activeGroup = groupOpen ? groupList.find((group) => group.id === groupOpen) || null : null;
  const canSaveGroup = gName.trim().length > 0 && gPicked.length >= 2 && !gSaving && !blocked;

  function openAdd(kind: "account" | "owed" = "account") {
    if (blocked) {
      setNotice("Can’t edit offline");
      return;
    }
    idem.current = crypto.randomUUID();
    setName("");
    setType("checking");
    setBalance("");
    setInstitution("");
    setHideDraft(false);
    setOwed(kind === "owed");
    setDueDate("");
    setError("");
    setGroupOpen("");
    setMode("add");
  }

  function openEdit(account: Account) {
    if (blocked || overlayHold === "offline") {
      setNotice("Can’t edit offline");
      return;
    }
    if (account.source !== "manual") return;
    setName(account.name);
    setType((TYPES as readonly string[]).includes(account.type) ? (account.type as (typeof TYPES)[number]) : "checking");
    setBalance(money(account.balanceCents));
    setInstitution(account.institution || "");
    setHideDraft(account.hiddenFromNetWorth);
    setOwed(account.type === "owed");
    setDueDate(account.nextDue || "");
    setError("");
    // The click that opens edit is still over the header's right edge, where Save
    // appears. Wait until that click finishes so it does not submit the form.
    window.setTimeout(() => setMode("edit"), 0);
  }

  // Rate, minimum payment and due date on a loan, card or owed item. The fields start from what is shown now.
  function openTerms(account: Account) {
    if (blocked || overlayHold === "offline") {
      setNotice("Can’t edit offline");
      return;
    }
    setTRate(typeof account.rateBps === "number" ? String(account.rateBps / 100) : "");
    setTMin(typeof account.minimumCents === "number" ? (account.minimumCents / 100).toFixed(2) : "");
    setTDue(account.type === "owed" ? "" : account.nextDue || "");
    setTError("");
    setMode("terms");
  }

  async function saveTerms(event: React.FormEvent) {
    event.preventDefault();
    if (!selected) return;
    if (blocked || overlayHold === "offline") {
      setNotice("Can’t edit offline");
      return;
    }
    // Only what changed is sent, so a value Ledger supplies is not copied into an entered one.
    const patch: Record<string, number | string | null> = {};
    const rateText = tRate.trim();
    const rate = rateText ? rateBpsFromInput(rateText) : null;
    if (rateText && rate == null) {
      setTError("Enter a rate from 0 to 100, up to 2 decimals.");
      return;
    }
    if (rate !== (typeof selected.rateBps === "number" ? selected.rateBps : null)) patch.rateBps = rate;
    const minText = tMin.trim();
    const minimum = minText ? centsFromInput(minText) : null;
    if (minText && minimum == null) {
      setTError("Enter a minimum payment, like 35.00.");
      return;
    }
    if (minimum !== (typeof selected.minimumCents === "number" ? selected.minimumCents : null)) patch.minimumCents = minimum;
    if (selected.type !== "owed" && (tDue || null) !== (selected.nextDue || null)) patch.nextDue = tDue || null;
    if (!Object.keys(patch).length) {
      closeForm();
      return;
    }
    if (savingRef.current) return;
    savingRef.current = true;
    setTSaving(true);
    setTError("");
    const response = await fetch(`/api/finance/accounts/${selected.id}/terms`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(patch),
    }).catch(() => null);
    savingRef.current = false;
    setTSaving(false);
    if (!response || !response.ok) {
      const failed = response ? ((await response.json().catch(() => null)) as { detail?: string } | null) : null;
      setTError(failed?.detail || "Couldn’t save those terms.");
      return;
    }
    closeForm();
    clearAccountWarm();
    await load();
  }

  function closeGroup() {
    setGroupOpen("");
    setGmode("");
    setGError("");
    setGroupError("");
    setConfirming(false);
  }

  function openGroup(id: string) {
    if (selectedId) router.push(listHref);
    setMode("");
    setGmode("");
    setGroupError("");
    setGroupOpen(id);
  }

  function openGroupForm(next: "new" | "edit", group?: Group) {
    if (blocked || overlayHold === "offline") {
      setNotice("Can’t edit offline");
      return;
    }
    if (selectedId) router.push(listHref);
    setGName(group ? group.name : "");
    setGPicked(group ? group.accountIds : []);
    setGError("");
    setNotice("");
    window.setTimeout(() => setGmode(next), 0);
  }

  /** Saves the whole list at once. Returns true when it took. */
  async function putGroups(next: Group[]) {
    const response = await fetch("/api/finance/accounts/groups", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ groups: next }),
    }).catch(() => null);
    if (!response) return "Couldn’t save that group.";
    if (!response.ok) {
      const failed = (await response.json().catch(() => null)) as { detail?: string } | null;
      return failed?.detail || "Couldn’t save that group.";
    }
    clearAccountWarm();
    await load();
    return "";
  }

  async function saveGroup(event: React.FormEvent) {
    event.preventDefault();
    if (blocked || overlayHold === "offline") {
      setNotice("Can’t edit offline");
      return;
    }
    if (!gName.trim()) {
      setGError("Name required.");
      return;
    }
    if (gPicked.length < 2) {
      setGError("Pick at least two accounts.");
      return;
    }
    if (savingRef.current) return;
    savingRef.current = true;
    setGSaving(true);
    setGError("");
    const editing = gmode === "edit" && activeGroup;
    const draft = { id: editing ? activeGroup.id : "", name: gName.trim(), accountIds: gPicked, hidden: editing ? activeGroup.hidden : false };
    const next = editing ? groupList.map((group) => (group.id === draft.id ? draft : group)) : [...groupList, draft];
    const failed = await putGroups(next);
    savingRef.current = false;
    setGSaving(false);
    if (failed) {
      setGError(failed);
      return;
    }
    setGmode("");
    if (!editing) setGroupOpen("");
  }

  async function toggleGroupHidden(group: Group) {
    if (blocked || overlayHold === "offline") {
      setNotice("Can’t edit offline");
      return;
    }
    setGroupError("");
    const failed = await putGroups(groupList.map((item) => (item.id === group.id ? { ...item, hidden: !item.hidden } : item)));
    if (failed) setGroupError(failed);
  }

  async function removeGroup() {
    if (!activeGroup || blocked || overlayHold === "offline") return;
    const failed = await putGroups(groupList.filter((item) => item.id !== activeGroup.id));
    setConfirming(false);
    if (failed) {
      setGroupError(failed);
      return;
    }
    closeGroup();
  }

  function closeForm() {
    setMode("");
    setError("");
    setTError("");
    setConfirming(false);
  }

  function rememberAccount(id: string) {
    try {
      sessionStorage.setItem("joehub.accounts.scroll", String(window.scrollY));
      sessionStorage.setItem("joehub.accounts.return", id);
    } catch {
      // Private mode can reject storage. The route still opens.
    }
  }

  function closeOverlay() {
    setTxnId("");
    setMode("");
    setConfirming(false);
    if (!selectedId) return;
    try {
      sessionStorage.setItem("joehub.accounts.return", selectedId);
    } catch {
      // The list still opens without restoring focus.
    }
    router.push(listHref);
  }

  async function toggleHide(account: Account) {
    if (blocked || overlayHold === "offline") {
      setNotice("Can’t edit offline");
      return;
    }
    setNotice("");
    setHideError("");
    // Shown in the panel, next to the switch, so it is visible on a phone too. A thrown fetch counts as a failure.
    const response = await fetch(`/api/finance/accounts/${account.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ hiddenFromNetWorth: !account.hiddenFromNetWorth }),
    }).catch(() => null);
    if (!response || !response.ok) {
      setHideError("Couldn’t update that account.");
      return;
    }
    clearAccountWarm();
    await load();
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (blocked || overlayHold === "offline") {
      setNotice("Can’t edit offline");
      return;
    }
    if (!name.trim()) {
      setError("Name required.");
      return;
    }
    const cents = centsFromInput(balance);
    if (cents == null || (owed && cents <= 0)) {
      setError(owed ? "Enter the amount left." : "Enter a valid balance.");
      return;
    }
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setError("");
    const body = owed
      ? { name: name.trim(), type: "owed", balanceCents: cents, dueDate, hiddenFromNetWorth: hideDraft }
      : { name: name.trim(), type, balanceCents: cents, institution: institution.trim(), hiddenFromNetWorth: hideDraft };
    const editing = mode === "edit" && selected?.source === "manual";
    const response = await fetch(editing ? `/api/finance/accounts/${selected.id}` : "/api/finance/accounts", {
      method: editing ? "PATCH" : "POST",
      headers: { "content-type": "application/json", ...(editing ? {} : { "idempotency-key": idem.current }) },
      body: JSON.stringify(body),
    });
    savingRef.current = false;
    setSaving(false);
    if (!response.ok) {
      const failed = (await response.json().catch(() => null)) as { detail?: string } | null;
      setError(failed?.detail || "Couldn’t save that account.");
      return;
    }
    const saved = (await response.json()) as Account;
    closeForm();
    if (!editing) router.push(`/finance/accounts/${saved.id}${suffix}`);
    clearAccountWarm();
    await load();
  }

  function startDelete() {
    if (panelOffline) return;
    setMoveCount(0);
    setMoveTo("");
    setDeleteError("");
    setConfirming(true);
  }

  async function remove() {
    if (!selected || blocked || overlayHold === "offline" || deleting) return;
    if (moveCount && !moveTo) {
      setDeleteError("Choose an account.");
      return;
    }
    setDeleting(true);
    const query = moveCount && moveTo ? `?moveTo=${encodeURIComponent(moveTo)}` : "";
    const response = await fetch(`/api/finance/accounts/${encodeURIComponent(selected.id)}${query}`, { method: "DELETE" }).catch(() => null);
    setDeleting(false);
    if (!response || !response.ok) {
      const failed = response ? ((await response.json().catch(() => null)) as { detail?: string; field?: string; transactions?: number } | null) : null;
      if (response?.status === 409 && failed?.field === "moveTo") {
        // It still has transactions: ask where they go, guessing the copy Ledger just added.
        setMoveCount(failed.transactions || 1);
        setMoveTo(moveGuess(selected, accounts));
        setDeleteError("");
        return;
      }
      setDeleteError(failed?.detail || "Couldn’t delete that account.");
      return;
    }
    setConfirming(false);
    closeForm();
    router.push(listHref);
    clearAccountWarm();
    await load();
  }

  const form = (
    <form id={formDomId} onSubmit={save} className="min-w-0">
      <label className="mb-4 block">
        <span className="mb-1.5 block text-body">Name</span>
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          onBlur={() => {
            if (!name.trim()) setError("Name required.");
          }}
          placeholder={owed ? "Who or what you owe" : "Account name"}
          autoComplete="off"
          inputMode="text"
          enterKeyHint="next"
          data-autofocus="true"
          className="h-[52px] w-full rounded-2xl border border-line bg-surface px-4 text-base text-ink outline-none focus:border-2 focus:border-ink"
        />
      </label>
      {owed ? null : <p className="mb-2 text-body">Type</p>}
      <div className={owed ? "hidden" : "flex flex-wrap gap-2"}>
        {TYPES.map((item) => (
          <button
            key={item}
            type="button"
            aria-pressed={type === item}
            onClick={() => setType(item)}
            className={`inline-flex min-h-11 items-center rounded-full border px-4 text-body font-medium ${type === item ? "border-ink bg-ink text-page" : "border-line text-muted"}`}
          >
            {TYPE_LABEL[item]}
          </button>
        ))}
      </div>
      <div className="mt-4 grid grid-cols-2 gap-3">
        <label className="min-w-0">
          <span className="mb-1.5 block text-body">{owed ? "Amount left" : "Balance"}</span>
          <input
          value={balance}
          onChange={(event) => setBalance(event.target.value)}
          onBlur={() => {
            if (balance.trim() && centsFromInput(balance) == null) setError(owed ? "Enter the amount left." : "Enter a valid balance.");
          }}
          placeholder="$0.00"
            inputMode="decimal"
            enterKeyHint="next"
            className="h-[52px] w-full rounded-2xl border border-line bg-surface px-4 text-base text-ink outline-none focus:border-2 focus:border-ink"
          />
        </label>
        {owed ? (
          <label className="min-w-0">
            <span className="mb-1.5 block text-body">Due date</span>
            <input
              type="date"
              value={dueDate}
              onChange={(event) => setDueDate(event.target.value)}
              aria-label="Due date (optional)"
              data-owed-due="true"
              className="h-[52px] w-full min-w-0 rounded-2xl border border-line bg-surface px-3 text-base text-ink outline-none focus:border-2 focus:border-ink"
            />
          </label>
        ) : (
          <label className="min-w-0">
            <span className="mb-1.5 block text-body">Institution</span>
            <input
              value={institution}
              onChange={(event) => setInstitution(event.target.value)}
              inputMode="text"
              enterKeyHint="done"
              className="h-[52px] w-full rounded-2xl border border-line bg-surface px-4 text-base text-ink outline-none focus:border-2 focus:border-ink"
            />
          </label>
        )}
      </div>
      {owed ? <p className="mt-2 text-meta text-muted">The due date is optional. With one, the forecast takes it out of cash that day.</p> : null}
      {mode === "edit" ? (
        <div className="mt-2 flex min-h-14 items-center justify-between gap-3">
          <span className="text-body font-medium">Hide from net worth</span>
          <HideSwitch on={hideDraft} disabled={blocked || panelOffline} onToggle={() => setHideDraft((value) => !value)} />
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="mt-3 text-body text-finance-dining">
          {error}
        </p>
      ) : null}
    </form>
  );

  const termsOwed = selected?.type === "owed";
  const termsForm = (
    <form id={termsFormId} onSubmit={saveTerms} className="min-w-0" data-terms-form="true">
      <p className="mb-4 text-meta text-muted">All three are optional. What you enter here is kept when Ledger updates, and clearing a field goes back to Ledger’s value, or Unknown.</p>
      <label className="mb-4 block">
        <span className="mb-1.5 block text-body">Rate (APR %)</span>
        <input
          value={tRate}
          onChange={(event) => setTRate(event.target.value)}
          placeholder="Unknown"
          inputMode="decimal"
          enterKeyHint="next"
          autoComplete="off"
          aria-label="Rate (APR %)"
          data-terms-field="rate"
          data-autofocus="true"
          className="h-[52px] w-full rounded-2xl border border-line bg-surface px-4 text-base text-ink outline-none focus:border-2 focus:border-ink"
        />
      </label>
      <label className="mb-4 block">
        <span className="mb-1.5 block text-body">Minimum payment</span>
        <input
          value={tMin}
          onChange={(event) => setTMin(event.target.value)}
          placeholder="Unknown"
          inputMode="decimal"
          enterKeyHint={termsOwed ? "done" : "next"}
          autoComplete="off"
          aria-label="Minimum payment"
          data-terms-field="minimum"
          className="h-[52px] w-full rounded-2xl border border-line bg-surface px-4 text-base text-ink outline-none focus:border-2 focus:border-ink"
        />
      </label>
      {termsOwed ? (
        <p className="text-meta text-muted">The due date of an owed item is changed with Edit at the top.</p>
      ) : (
        <label className="block">
          <span className="mb-1.5 block text-body">Due date</span>
          <input
            type="date"
            value={tDue}
            onChange={(event) => setTDue(event.target.value)}
            aria-label="Due date"
            data-terms-field="due"
            className="h-[52px] w-full min-w-0 rounded-2xl border border-line bg-surface px-3 text-base text-ink outline-none focus:border-2 focus:border-ink"
          />
        </label>
      )}
      {tError ? (
        <p role="alert" data-terms-error="true" className="mt-3 text-body text-finance-dining">
          {tError}
        </p>
      ) : null}
    </form>
  );

  // The group form: a name, and the accounts to put in it. Only accounts that are in no other group are offered,
  // and once one is picked the other side (assets or debt) waits, because a group holds one or the other.
  const pickable = accounts.filter((account) => {
    if (account.closed) return false;
    return !groupList.some((group) => group.accountIds.includes(account.id) && !(gmode === "edit" && group.id === activeGroup?.id));
  });
  const pickedSide = gPicked.length ? isDebtType(accounts.find((account) => account.id === gPicked[0])?.type) : null;
  const groupForm = (
    <form id={gFormId} onSubmit={saveGroup} className="min-w-0" data-group-form="true">
      <label className="mb-4 block">
        <span className="mb-1.5 block text-body">Name</span>
        <input
          value={gName}
          onChange={(event) => setGName(event.target.value)}
          placeholder="Group name"
          autoComplete="off"
          maxLength={40}
          data-autofocus="true"
          className="h-[52px] w-full rounded-2xl border border-line bg-surface px-4 text-base text-ink outline-none focus:border-2 focus:border-ink"
        />
      </label>
      <p className="mb-1 text-body">Accounts</p>
      <p className="mb-2 text-meta text-muted">Pick two or more. A group holds assets or debts, not both.</p>
      <ul className="border-t border-line">
        {pickable.map((account) => {
          const on = gPicked.includes(account.id);
          const off = !on && pickedSide !== null && isDebtType(account.type) !== pickedSide;
          return (
            <li key={account.id}>
              <button
                type="button"
                role="checkbox"
                aria-checked={on}
                disabled={off}
                data-pick={account.id}
                onClick={() => setGPicked((current) => (on ? current.filter((id) => id !== account.id) : [...current, account.id]))}
                className="flex min-h-[56px] w-full items-center gap-3 border-b border-line py-2 text-left disabled:opacity-40"
              >
                <span className={`inline-flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-md border ${on ? "border-ink bg-ink text-page" : "border-line"}`} aria-hidden="true">
                  {on ? (
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M5 12.5l4.5 4.5L19 7.5" />
                    </svg>
                  ) : null}
                </span>
                <span className="min-w-0 flex-1 truncate text-body">{account.name}</span>
                <span className="shrink-0 text-body tabular-nums text-muted">{money(account.balanceCents)}</span>
              </button>
            </li>
          );
        })}
      </ul>
      {gError ? (
        <p role="alert" className="mt-3 text-body text-finance-dining">
          {gError}
        </p>
      ) : null}
    </form>
  );

  const openTxn = rows.find((row) => row.id === txnId) || null;
  const panelHold = overlayHold;
  const offlineBanner = panelOffline ? (
    <p role="status" data-state="offline" className="mt-4 rounded-2xl bg-table-header px-4 py-3 text-left text-body text-ink dark:bg-white/10">
      You are offline.
    </p>
  ) : null;
  // The same sum as the parent row: only members that count (not hidden alone), or every member once the group is hidden.
  const groupTotal = (group: Group) =>
    group.accountIds.reduce((sum, id) => {
      const account = accounts.find((item) => item.id === id);
      return account && (group.hidden || !account.hiddenFromNetWorth) ? sum + account.balanceCents : sum;
    }, 0);
  const overlayBody = panelHold === "error" ? (
    <LoadError onRetry={() => { clearAccountWarm(); void load(); }} />
  ) : panelHold === "skel" || opening ? (
    <div data-skeleton="account" aria-busy="true" className="px-5 py-4">
      <TextLine height={12} width={120} />
      <TextLine height={24} width={160} className="mt-3" />
      <TextLine height={12} width={180} className="mt-3" />
      {[0, 1, 2, 3].map((item) => (
        <div key={item} className="mt-4 flex items-center justify-between gap-3">
          <span className="flex flex-1 flex-col gap-1.5">
            <TextLine height={13} width="70%" />
            <TextLine height={12} width="46%" />
          </span>
          <TextLine height={13} width={64} />
        </div>
      ))}
    </div>
  ) : gmode ? (
    <div className="px-5 py-4">{groupForm}</div>
  ) : groupOpen ? (
    activeGroup ? (
      <div className="px-5 py-4" data-group-panel={activeGroup.id}>
        <p className="text-meta text-muted">{activeGroup.accountIds.length} accounts</p>
        <p className={`mt-1 text-title font-medium tabular-nums ${activeGroup.hidden ? "text-muted" : ""}`} data-group-total={groupTotal(activeGroup)}>
          {money(groupTotal(activeGroup))}
        </p>
        <p className="mt-1 text-meta text-muted">{activeGroup.hidden ? "Not counted in net worth" : "Counted in net worth"}</p>
        <div className="mt-4 flex min-h-14 items-center justify-between gap-3 rounded-[20px] border border-line px-4">
          <span className="text-body font-medium">Hide group from net worth</span>
          <HideSwitch on={activeGroup.hidden} disabled={panelOffline} label="Hide group from net worth" onToggle={() => void toggleGroupHidden(activeGroup)} />
        </div>
        {groupError ? (
          <p role="alert" data-group-error="true" className="mt-2 text-meta text-warn">
            {groupError}
          </p>
        ) : null}
        <h2 className="mt-5 text-section font-medium">Accounts</h2>
        <ul className="mt-1 border-t border-line">
          {activeGroup.accountIds
            .map((id) => accounts.find((account) => account.id === id))
            .filter((account): account is Account => Boolean(account))
            .map((account) => (
              <li key={account.id}>
                <Link
                  href={`/finance/accounts/${account.id}${suffix}`}
                  data-group-member={account.id}
                  onClick={() => {
                    rememberAccount(account.id);
                    setGroupOpen("");
                  }}
                  className="flex min-h-[56px] items-center gap-3 border-b border-line py-2 text-ink hover:text-ink focus:text-ink"
                >
                  <span className="min-w-0 flex-1 truncate text-body">{account.name}</span>
                  <span className="shrink-0 text-body font-medium tabular-nums">{money(account.balanceCents)}</span>
                  <Icon name="chevron" size={16} className="shrink-0 text-inactive" />
                </Link>
              </li>
            ))}
        </ul>
        <button type="button" disabled={panelOffline} onClick={() => { if (!panelOffline) setConfirming(true); }} className="mt-2 flex min-h-11 items-center text-body font-medium" style={{ color: "var(--ink)", opacity: panelOffline ? 0.4 : 1 }}>
          Delete group
        </button>
        {offlineBanner}
      </div>
    ) : (
      <p className="px-5 py-16 text-center text-body text-muted">That group is gone.</p>
    )
  ) : mode === "terms" ? (
    <div className="px-5 py-4">{termsForm}</div>
  ) : mode ? (
    <div className="px-5 py-4">
      {form}
      {mode === "edit" ? (
        <button type="button" data-delete-account="true" disabled={panelOffline} onClick={startDelete} className="mt-2 flex min-h-11 items-center text-body font-medium" style={{ color: "var(--ink)", opacity: panelOffline ? 0.4 : 1 }}>
          Delete
        </button>
      ) : null}
    </div>
  ) : openTxn && selected ? (
    <div className="px-5 py-4">
      <p className={`text-title font-medium tabular-nums ${openTxn.amountCents < 0 ? "" : "text-finance-positive"}`}>{`${openTxn.amountCents < 0 ? "−" : "+"}${money(Math.abs(openTxn.amountCents))}`}</p>
      <p className="mt-1 text-meta text-muted">{openTxn.meta}</p>
      <dl className="mt-4 rounded-[20px] border border-line px-4 py-2">
        {[
          ["Account", selected.name],
          ["Category", openTxn.meta.split("·")[1]?.trim() || "Uncategorized"],
          ["Date", openTxn.meta.split("·")[0]?.trim() || ""],
        ].map(([label, value]) => (
          <div key={label} className="flex items-center justify-between gap-3 py-3">
            <dt className="text-body text-muted">{label}</dt>
            <dd className="text-body font-medium">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  ) : selected ? (
    <div className="px-5 py-4">
      <p className="text-meta text-muted">{sourceLine(selected)}</p>
      <p className="mt-1 text-title font-medium tabular-nums">{money(selected.balanceCents)}</p>
      <p className="mt-1 text-meta text-muted">
        {selected.stale ? (
          <>
            <span className="text-warn">Stale</span>
            {selected.balanceAsOf ? " · " : ""}
          </>
        ) : null}
        {selected.balanceAsOf ? stamp(selected.balanceAsOf) : ""}
        {selected.estimate ? " · est." : ""}
      </p>
      {isDebtType(selected.type) ? (
        <div className="mt-4 flex items-center justify-between gap-3">
          <h2 className="text-section font-medium">Terms</h2>
          <button type="button" data-edit-terms="true" disabled={panelOffline} aria-disabled={panelOffline || undefined} onClick={() => openTerms(selected)} className={`inline-flex min-h-11 items-center px-2 text-body font-medium ${panelOffline ? "text-muted opacity-50" : "text-muted hover:text-ink"}`}>
            Edit
          </button>
        </div>
      ) : null}
      {isDebtType(selected.type) ? (
        <dl className="rounded-[20px] border border-line px-4 py-1" data-debt-details={selected.id}>
          {[
            ["rate", "Rate", typeof selected.rateBps === "number" ? `${(selected.rateBps / 100).toFixed(2)}%` : ""],
            ["minimum", "Minimum payment", typeof selected.minimumCents === "number" ? money(selected.minimumCents) : ""],
            ["due", "Due date", selected.nextDue ? ymdDate(selected.nextDue, true) : ""],
          ].map(([key, label, value]) => (
            <div key={key} className="flex items-start justify-between gap-3 border-b border-line py-3 last:border-b-0" data-debt-field={key}>
              <dt className="text-body text-muted">{label}</dt>
              <dd className="text-right">
                <span className={`block text-body font-medium ${value ? "tabular-nums" : "text-muted"}`}>{value || "Unknown"}</span>
                {value && selected.termsUpdatedAt && selected.termsManual?.includes(key === "rate" ? "rateBps" : key === "minimum" ? "minimumCents" : "nextDue") ? (
                  <span className="block text-meta text-muted" data-terms-updated={key}>Updated {stamp(selected.termsUpdatedAt)}</span>
                ) : value && selected.updatedAt ? (
                  <span className="block text-meta text-muted">Updated {stamp(selected.updatedAt)}</span>
                ) : null}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      <div className="mt-4 flex min-h-14 items-center justify-between gap-3 rounded-[20px] border border-line px-4">
        <span className="text-body font-medium">Hide from net worth</span>
        <HideSwitch on={selected.hiddenFromNetWorth} disabled={panelOffline} onToggle={() => void toggleHide(selected)} />
      </div>
      {hideError ? (
        <p role="alert" data-hide-error="true" className="mt-2 text-meta text-warn">
          {hideError}
        </p>
      ) : null}
      <h2 className="mt-5 text-section font-medium">Recent</h2>
      {panelHold === "empty" || rows.length === 0 ? (
        <p className="py-6 text-body text-muted">No transactions.</p>
      ) : (
        <ul>
          {rows.map((row) => (
            <li key={row.id}>
              <button type="button" onClick={() => setTxnId(row.id)} className="flex w-full items-center gap-3 py-2.5 text-left">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body font-medium">{row.payee}</span>
                  <span className="mt-0.5 block text-meta text-muted">{row.meta}</span>
                </span>
                <span className={`shrink-0 text-body font-medium tabular-nums ${row.amountCents > 0 ? "text-finance-positive" : ""}`}>{`${row.amountCents < 0 ? "−" : "+"}${money(Math.abs(row.amountCents))}`}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {selected.source === "ledger" ? (
        <button type="button" data-delete-account="true" disabled={panelOffline} onClick={startDelete} className="mt-4 flex min-h-11 items-center text-body font-medium" style={{ color: "var(--ink)", opacity: panelOffline ? 0.4 : 1 }}>
          Delete account
        </button>
      ) : null}
      {offlineBanner}
    </div>
  ) : (
    <p className="px-5 py-16 text-center text-body text-muted">Select an account</p>
  );

  const view = accountsView(accounts, groupList);
  const ungrouped = accounts.filter((account) => !account.closed && !groupList.some((group) => group.accountIds.includes(account.id)));
  const canGroup = ungrouped.filter((account) => isDebtType(account.type)).length >= 2 || ungrouped.filter((account) => !isDebtType(account.type)).length >= 2;
  const stale = staleSummary(accounts);
  const totals = view.totals;
  const verdict = accountsVerdict(totals, snapshot?.balanceSince ?? null, screenToday(asOf)) as { tone: "plain" | "gain"; text: string } | null;
  const panelOpen = Boolean(selected || mode || opening || groupOpen || gmode || payoffOpen);
  const panelTitle = gmode ? (gmode === "edit" ? "Edit group" : "New group") : activeGroup && groupOpen ? activeGroup.name : mode ? (mode === "terms" ? "Edit terms" : mode === "edit" ? (owed ? "Edit owed" : "Edit account") : owed ? "Add owed" : "Add account") : openTxn ? openTxn.payee : selected?.name || "Account";
  const saveButton = (formId: string, enabled: boolean) => (
    <button type="submit" form={formId} disabled={!enabled} className="inline-flex h-11 min-w-11 items-center justify-center bg-transparent p-0 disabled:opacity-50">
      <span className="inline-flex h-8 items-center justify-center rounded-xl bg-brand px-3.5 text-body font-medium text-on-brand">Save</span>
    </button>
  );
  const editButton = (onEdit: () => void) => (
    <button type="button" disabled={panelOffline} aria-disabled={panelOffline || undefined} onClick={onEdit} className={`inline-flex h-11 items-center px-2 text-body font-medium ${panelOffline ? "text-muted opacity-50" : "text-finance-primary"}`}>
      Edit
    </button>
  );
  const panelAction = gmode
    ? saveButton(gFormId, canSaveGroup)
    : groupOpen && activeGroup
      ? editButton(() => openGroupForm("edit", activeGroup))
      : mode === "terms"
        ? saveButton(termsFormId, !tSaving && !blocked)
      : mode
        ? saveButton(formDomId, canSave)
        : selected?.source === "manual" && !openTxn
          ? editButton(() => openEdit(selected))
          : null;
  const bannerInset = "mx-5 mt-3";
  const statusBanners = (
    <>
      {shownTone === "offline" && snapshot?.updatedAt ? (
        <p role="status" data-offline="true" data-link="offline" className={`${bannerInset} flex items-start gap-2.5 rounded-2xl border border-line bg-surface px-3.5 py-3 text-ink`}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="mt-0.5 shrink-0" aria-hidden="true">
            <path d="M2 8.82A15 15 0 0 1 12 5c2.5 0 4.85.6 6.94 1.66M5 12.5A10 10 0 0 1 12 10c1.6 0 3.1.37 4.45 1.03M8.5 16a5 5 0 0 1 7 0M12 20h.01M2 2l20 20" />
          </svg>
          <span>
            <span className="block text-body font-medium">Offline</span>
            <span className="mt-0.5 block text-meta text-muted">Last updated {stamp(snapshot.updatedAt)} America/Detroit</span>
          </span>
        </p>
      ) : null}
      {shownTone === "reconnecting" ? (
        <p role="status" data-offline="true" data-link="reconnecting" className={`${bannerInset} rounded-2xl border border-[color-mix(in_srgb,var(--warn)_35%,transparent)] bg-[color-mix(in_srgb,var(--warn)_14%,var(--surface))] px-3.5 py-3 text-body font-medium text-ink`}>
          Reconnecting…
        </p>
      ) : null}
      {shownTone === "back" ? (
        <p role="status" data-link="back" className={`${bannerInset} flex items-center justify-between gap-3 rounded-2xl border border-line bg-surface px-3.5 py-3 text-body font-medium text-ink`}>
          <span>Back online</span>
          <button type="button" className="min-h-11 px-2 text-meta font-medium text-muted" onClick={() => setTone("")}>
            Dismiss
          </button>
        </p>
      ) : null}
    </>
  );

  // One kind of row: name and balance, one muted line, chevron. The whole row opens the account's panel.
  function accountRow(account: Account, hidden: boolean) {
    const current = account.id === selectedId;
    return (
      <li key={account.id}>
        <Link
          href={`/finance/accounts/${account.id}${suffix}`}
          data-account-row={account.id}
          onPointerDown={() => prefetchAccount(account.id, asOf)}
          onMouseEnter={() => prefetchAccount(account.id, asOf)}
          onClick={() => rememberAccount(account.id)}
          aria-current={current ? "true" : undefined}
          className={`flex min-h-[64px] items-center gap-3 border-b border-line py-3 text-ink hover:text-ink focus:text-ink ${current ? "row-selected -mx-3 rounded-xl px-3" : ""}`}
        >
          <span className="min-w-0 flex-1">
            <span className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 truncate text-body text-ink">{account.name}</span>
              <span className={`shrink-0 text-body font-medium tabular-nums ${hidden ? "text-muted" : ""}`}>{money(account.balanceCents)}</span>
            </span>
            <RowNote account={account} />
          </span>
          <Icon name="chevron" size={16} className="shrink-0 text-inactive" />
        </Link>
      </li>
    );
  }

  // One of Joe's own groups: a parent row with the combined balance. It opens the group's panel, which lists its accounts.
  function groupRow(group: { id: string; name: string; totalCents: number; accounts: Account[]; allAccounts?: Account[] }, hidden: boolean) {
    const count = (group.allAccounts || group.accounts).length;
    return (
      <li key={group.id}>
        <button
          type="button"
          data-group-row={group.id}
          data-group-total={group.totalCents}
          onClick={() => openGroup(group.id)}
          aria-current={group.id === groupOpen ? "true" : undefined}
          className={`flex min-h-[64px] w-full items-center gap-3 border-b border-line py-3 text-left text-ink ${group.id === groupOpen ? "row-selected -mx-3 rounded-xl px-3" : ""}`}
        >
          <span className="min-w-0 flex-1">
            <span className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 truncate text-body text-ink">{group.name}</span>
              <span className={`shrink-0 text-body font-medium tabular-nums ${hidden ? "text-muted" : ""}`}>{money(group.totalCents)}</span>
            </span>
            <span className="mt-0.5 block text-meta text-muted">{count} accounts</span>
          </span>
          <Icon name="chevron" size={16} className="shrink-0 text-inactive" />
        </button>
      </li>
    );
  }

  // A group: a muted label with its subtotal, then its rows. Loans stay collapsed when long.
  function groupBlock(name: string, totalCents: number, rowsInGroup: Account[]) {
    const longLoans = name === "Loans" && rowsInGroup.length > COLLAPSE_AT;
    const holdsSelection = longLoans && rowsInGroup.some((account) => account.id === selectedId);
    const expanded = !longLoans || Boolean(openGroups.Loans) || holdsSelection;
    const visible = expanded ? rowsInGroup : [];
    return (
      <div key={name} data-group={name} data-group-total={totalCents}>
        <h3 className="mt-5 flex items-baseline justify-between gap-3 text-meta text-muted">
          <span>{name}</span>
          <span className="tabular-nums">{money(totalCents)}</span>
        </h3>
        <ul className="mt-1 border-t border-line">
          {longLoans && !expanded ? (
            <li>
              <button
                type="button"
                data-loans="show"
                className="flex min-h-[64px] w-full items-center gap-3 border-b border-line py-3 text-left text-body text-ink"
                onClick={() => setOpenGroups((current) => ({ ...current, Loans: true }))}
              >
                <span className="min-w-0 flex-1">Show {rowsInGroup.length} loans</span>
                <Icon name="chevron" size={16} className="shrink-0 rotate-90 text-inactive" />
              </button>
            </li>
          ) : null}
          {visible.map((account) => accountRow(account, false))}
          {longLoans && expanded ? (
            <li>
              <button
                type="button"
                data-loans="hide"
                className="flex min-h-[64px] w-full items-center gap-3 border-b border-line py-3 text-left text-body text-ink"
                onClick={() => setOpenGroups((current) => ({ ...current, Loans: false }))}
              >
                <span className="min-w-0 flex-1">Hide loans</span>
                <Icon name="chevron" size={16} className="shrink-0 -rotate-90 text-inactive" />
              </button>
            </li>
          ) : null}
        </ul>
      </div>
    );
  }

  function retryLoad() {
    setFailed(false);
    restart();
    void load().catch(() => {
      if (!navigator.onLine) setTone("offline");
      else setFailed(true);
    });
  }

  return (
    <main className="finance-type relative mx-auto w-full min-w-0 max-w-[1080px] text-ink" data-from={fromMore ? "more" : "finance"} data-ready={showList || hold === "empty" ? "true" : phase === "error" ? "error" : undefined} data-accounts={empty ? "empty" : "list"} data-layout={wide ? "panel" : "sheet"}>
      <header className="flex items-center justify-between px-5 pt-2 lg:max-w-[600px]">
        <div>
          {fromMore ? (
            <Link href="/more#accounts" className="inline-flex min-h-11 items-center pr-2 text-body">
              ‹ More
            </Link>
          ) : null}
          <p className="text-meta text-muted"><Wordmark /></p>
          <h1 className="text-title font-medium">{fromMore ? "Accounts" : "Finance"}</h1>
        </div>
        <button type="button" aria-label="Add a manual account" aria-disabled={blocked || undefined} onClick={() => openAdd()} className={`min-h-11 min-w-11 px-2 text-body font-medium ${blocked ? "text-muted opacity-50" : "text-finance-primary"}`}>
          Add
        </button>
      </header>
      <div className="mt-3">
        <FinanceTabs />
      </div>

      <div className={wide && panelOpen ? "flex min-w-0 items-start gap-6" : "min-w-0"}>
        <div className="min-w-0 flex-1 pb-10 lg:max-w-[600px]">
          {statusBanners}
          {bones && hold !== "empty" ? <AccountsSkeleton /> : null}
          {!showList && !bones && phase === "error" ? <LoadError onRetry={retryLoad} /> : null}
          {hold === "empty" || (showList && empty) ? (
            <div className="reveal px-5 py-16 text-center" data-state="empty">
              <p className="text-body">No accounts.</p>
              <p className="mx-auto mt-1 max-w-[320px] text-meta text-muted">Ledger adds your bank accounts when it syncs. Tap Add for a loan or anything else it can’t see.</p>
            </div>
          ) : null}
          {showList && snapshot && !empty ? (
            <div className="reveal px-5" data-reveal="accounts">
              <section className="pt-6" data-headline="netWorth" data-net-worth={totals.netWorthCents} data-assets={totals.assetsCents} data-debt={totals.debtCents} data-cash={totals.cashCents}>
                <p className="text-meta text-muted">Net worth</p>
                <p className="mt-2 leading-none tabular-nums text-ink">
                  <span className="text-ui-40 tracking-tight">{wholeDollars(totals.netWorthCents)}</span>
                  <span className="text-section text-muted">.{String(Math.abs(totals.netWorthCents) % 100).padStart(2, "0")}</span>
                </p>
                <p className="mt-2 text-meta text-muted tabular-nums" data-reconcile="true">
                  {money(totals.assetsCents)} assets − {money(totals.debtCents)} debt
                </p>
                {verdict ? (
                  <p className={`mt-1 text-meta ${verdict.tone === "gain" ? "text-gain" : "text-muted"}`} data-verdict={verdict.tone}>
                    {verdict.text}
                  </p>
                ) : null}
                {view.hidden.groups.length ? (
                  <p className="mt-1 text-meta text-muted" data-excluded-note={view.hidden.groups.length}>
                    Not counting {view.hidden.groups.length} hidden {view.hidden.groups.length === 1 ? "group" : "groups"}
                  </p>
                ) : null}
                {stale.count ? (
                  <p className="mt-1 text-meta text-warn" data-stale-summary={stale.count}>
                    {stale.count} {stale.count === 1 ? "balance" : "balances"} not updated{stale.since ? ` since ${shortDate(stale.since)}` : ""}
                  </p>
                ) : null}
              </section>
              {shownTone === "offline" ? (
                <p role="status" className="mt-4 rounded-2xl border border-line bg-surface px-3.5 py-3 text-body font-medium text-ink">
                  Can’t edit offline
                </p>
              ) : notice ? (
                <p role="status" className="mt-4 text-body">
                  {notice}
                </p>
              ) : null}
              {view.sides.map((side) =>
                side.groups.length || side.parents.length || side.key === "debt" ? (
                  <section key={side.key} className="mt-8" data-side={side.key} data-side-total={side.totalCents}>
                    <h2 className="flex items-baseline justify-between gap-3 text-section font-medium">
                      <span>{side.label}</span>
                      <span className="tabular-nums">{money(side.totalCents)}</span>
                    </h2>
                    {side.parents.length ? <ul className="mt-2 border-t border-line">{side.parents.map((group) => groupRow(group, false))}</ul> : null}
                    {side.groups.map((group) => groupBlock(group.name, group.totalCents, group.accounts))}
                    {side.key === "debt" ? (
                      <>
                        {side.groups.length || side.parents.length ? null : <p className="mt-2 text-body text-muted" data-debt-empty="true">No debts.</p>}
                        <div className="mt-3 flex flex-wrap items-center gap-x-6">
                        {side.groups.length || side.parents.length ? (
                          <button type="button" data-open-payoff="true" onClick={() => setPayoffOpen(true)} className="flex min-h-11 items-center text-body font-medium text-finance-primary">
                            Payoff plans
                          </button>
                        ) : null}
                        <button type="button" data-add-owed="true" aria-disabled={blocked || undefined} onClick={() => openAdd("owed")} className={`flex min-h-11 items-center text-body font-medium ${blocked ? "text-muted opacity-50" : "text-finance-primary"}`}>
                          Add owed
                        </button>
                        </div>
                      </>
                    ) : null}
                  </section>
                ) : null,
              )}
              {view.hidden.accounts.length || view.hidden.groups.length ? (
                <section className="mt-8" data-side="hidden" data-side-total={view.hidden.totalCents}>
                  <h2 className="flex items-baseline justify-between gap-3 text-section font-medium text-muted">
                    <span>Hidden</span>
                    <span className="tabular-nums">{money(view.hidden.totalCents)}</span>
                  </h2>
                  <p className="mt-0.5 text-meta text-muted">Not counted in net worth</p>
                  <ul className="mt-2 border-t border-line">
                    {view.hidden.groups.map((group) => groupRow(group, true))}
                    {view.hidden.accounts.map((account) => accountRow(account, true))}
                  </ul>
                </section>
              ) : null}
              {canGroup && !blocked ? (
                <button type="button" data-group-new="true" onClick={() => openGroupForm("new")} className="mt-6 flex min-h-11 items-center text-body font-medium text-finance-primary">
                  Group accounts
                </button>
              ) : null}
              {snapshot.updatedAt ? (
                <p className="mt-6 text-meta text-muted" data-updated="true">
                  Balances as of {stamp(snapshot.updatedAt)}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>

        {wide && payoffOpen ? <PayoffPanel wide asOf={asOf} onClose={() => setPayoffOpen(false)} /> : null}
        {wide && !payoffOpen && (selected || mode || opening || groupOpen || gmode) ? (
          <OverlayPanel
            wide
            depth={openTxn || mode || gmode ? 1 : 0}
            title={panelTitle}
            onClose={gmode || groupOpen ? closeGroup : selected || opening ? closeOverlay : closeForm}
            onBack={gmode === "edit" ? () => { setGmode(""); setGError(""); } : openTxn ? () => setTxnId("") : mode && selected ? closeForm : undefined}
            form={Boolean(mode || gmode)}
            nested={Boolean(openTxn)}
            confirming={confirming}
            slim={Boolean(mode || gmode)}
            sheet={Boolean(mode || gmode)}
            action={panelAction}
          >
            {overlayBody}
          </OverlayPanel>
        ) : null}
      </div>

      {!wide && payoffOpen ? <PayoffPanel wide={false} asOf={asOf} onClose={() => setPayoffOpen(false)} /> : null}

      {!wide && !payoffOpen && (selected || mode || opening || groupOpen || gmode) ? (
        <OverlayPanel
          wide={false}
          depth={openTxn || mode || gmode ? 1 : 0}
          title={panelTitle}
          onClose={gmode || groupOpen ? closeGroup : selected || opening ? closeOverlay : closeForm}
          onBack={gmode === "edit" ? () => { setGmode(""); setGError(""); } : openTxn ? () => setTxnId("") : mode && selected ? closeForm : undefined}
          form={Boolean(mode || gmode)}
          nested={Boolean(openTxn)}
          confirming={confirming}
          slim={Boolean(mode || gmode)}
          sheet={Boolean(mode || gmode)}
          action={panelAction}
        >
          {overlayBody}
        </OverlayPanel>
      ) : null}

      {confirming ? (
        <div ref={confirmRef}>
          {groupOpen && activeGroup ? (
            <ConfirmDialog title="Delete this group?" detail="Its accounts stay. They just aren’t grouped." onCancel={() => setConfirming(false)} onConfirm={() => void removeGroup()} />
          ) : (
            <ConfirmDialog
              title="Delete this account?"
              detail={
                moveCount
                  ? `${moveCount === 1 ? "Its 1 transaction moves" : `Its ${moveCount} transactions move`} to the account you pick, with any bills or income paid from it.`
                  : selected?.source === "ledger"
                    ? "Ledger won’t add it back."
                    : undefined
              }
              error={deleteError}
              confirmLabel={moveCount ? "Move and delete" : "Delete"}
              confirmDisabled={deleting || (moveCount > 0 && !moveTo)}
              onCancel={() => setConfirming(false)}
              onConfirm={() => void remove()}
            >
              {moveCount && selected ? (
                <label className="mt-3 block">
                  <span className="mb-1.5 block text-meta text-muted">Move to</span>
                  <select
                    data-move-to="true"
                    value={moveTo}
                    onChange={(event) => {
                      setMoveTo(event.target.value);
                      setDeleteError("");
                    }}
                    className="h-11 w-full rounded-xl border border-line bg-surface px-3 text-body text-ink outline-none focus:border-2 focus:border-ink"
                  >
                    <option value="">Choose an account</option>
                    {accounts
                      .filter((account) => account.id !== selected.id && !account.closed)
                      .map((account) => (
                        <option key={account.id} value={account.id}>
                          {accountLabel(account)}
                        </option>
                      ))}
                  </select>
                </label>
              ) : null}
            </ConfirmDialog>
          )}
        </div>
      ) : null}

    </main>
  );
}
