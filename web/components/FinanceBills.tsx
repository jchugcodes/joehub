"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { billMoney } from "../lib/bills.mjs";
import { focusReturnSelector, readOverlayHold } from "../lib/overlay-motion.mjs";
import { readSkeletonHold } from "../lib/skeleton-gate.mjs";
import { BillsSkeleton, LoadError, RefreshBar, TextLine } from "./Skeleton";
import { useSkeletonPhase } from "./SkeletonHold";
import { useOverlayHolds, useOverlays, useSkeletonHolds, useSkeletons } from "./LivePages";
import { CategoryMark } from "./CategoryMark";
import { FinanceTabs } from "./FinanceTabs";
import { ConfirmDialog, OverlayPanel } from "./OverlayPanel";
import { Sheet } from "./Sheet";
import { Wordmark } from "./Brand";

type Payment = { id: string; amountCents: number; accountName: string; label: string };
type Bill = {
  id: string;
  name: string;
  amountCents: number | null;
  dueDate: string;
  recurrence: "monthly" | "weekly" | "yearly";
  category: string | null;
  categoryName: string;
  accountId: string;
  accountName: string;
  paid: boolean;
  group: string;
  dueLabel: string;
  payments: Payment[];
};
type AccountOption = { id: string; name: string };
type Snapshot = { updatedAt: string | null; empty?: boolean; today?: string; bills: Bill[]; accounts: AccountOption[] };

const GROUPS = ["Overdue", "This week", "Later"];
const REPEATS = [
  { id: "monthly", name: "Monthly" },
  { id: "weekly", name: "Weekly" },
  { id: "yearly", name: "Yearly" },
] as const;
// Used only until the live bucket list loads (or if it can't), like the transaction picker.
const FALLBACK_BUCKETS: Bucket[] = [
  { slug: "dining-out", name: "Dining Out" },
  { slug: "groceries", name: "Groceries" },
  { slug: "transport", name: "Transport" },
  { slug: "subscriptions", name: "Subscriptions" },
  { slug: "shopping", name: "Shopping" },
  { slug: "utilities", name: "Utilities" },
  { slug: "health-fitness", name: "Health & Fitness" },
  { slug: "fun", name: "Fun" },
  { slug: "school", name: "School" },
  { slug: "other", name: "Other" },
];
const UNCATEGORIZED: Bucket = { slug: "", name: "Uncategorized" };

type Bucket = { slug: string; name: string };

function money(cents: number | null | undefined) {
  return billMoney(cents);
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

function centsFromInput(value: string) {
  const text = value.trim().replace(/[$,\s]/g, "");
  if (!/^\d+(\.\d{0,2})?$/.test(text)) return null;
  const [whole, frac = ""] = text.split(".");
  const cents = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  if (!Number.isSafeInteger(cents) || cents <= 0 || cents > 100_000_000) return null;
  return cents;
}

function PaidSwitch({ on, muted, disabled = false, onToggle }: { on: boolean; muted: boolean; disabled?: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label="Paid"
      aria-disabled={muted || disabled || undefined}
      disabled={disabled}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (disabled) return;
        onToggle();
      }}
      className={`inline-flex min-h-11 min-w-11 items-center justify-end ${muted || disabled ? "opacity-40" : ""}`}
    >
      <span className={`relative h-[31px] w-[51px] rounded-full ${on ? "bg-brand" : "bg-subtle-border"}`}>
        <span className={`absolute top-[2px] h-[27px] w-[27px] rounded-full bg-white shadow ${on ? "left-[22px]" : "left-[2px]"}`} />
      </span>
    </button>
  );
}

export function FinanceBills({ selectedId = "" }: { selectedId?: string }) {
  const router = useRouter();
  const search = useSearchParams();
  const asOf = search.get("asOf") || "";
  const previewEmpty = search.get("view") === "empty";
  const skeletonOn = useSkeletons();
  const holdsOn = useSkeletonHolds();
  const hold = readSkeletonHold(search, holdsOn);
  const overlayOn = useOverlays();
  const overlayHold = readOverlayHold(search, useOverlayHolds());
  const [reloading, setReloading] = useState(false);
  const seenRef = useRef(false);
  const skeletonRef = useRef(false);
  skeletonRef.current = skeletonOn;
  const previewLink = search.get("link") || "";
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [failed, setFailed] = useState(false);
  const pendingBills = !snapshot && !failed && hold !== "refresh" && hold !== "empty" && hold !== "error" && hold !== "skel";
  const { phase, refreshing, restart } = useSkeletonPhase(skeletonOn, hold, pendingBills, Boolean(snapshot) || hold === "refresh" || hold === "empty", failed && !snapshot);
  const bones = skeletonOn && (hold === "skel" || phase === "skeleton");
  // A failed first load (online) ends the skeleton and offers Retry, instead of holding the skeleton forever.
  const showError = skeletonOn && (hold === "error" || (failed && !snapshot && phase !== "skeleton"));
  const showEmptyHold = skeletonOn && hold === "empty";
  const showBar = skeletonOn && (reloading || refreshing);
  const [wide, setWide] = useState(false);
  const [tone, setTone] = useState("");
  const [notice, setNotice] = useState("");
  const [mode, setMode] = useState<"" | "add" | "edit">("");
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [amount, setAmount] = useState("");
  const [due, setDue] = useState("");
  const [recurrence, setRecurrence] = useState<(typeof REPEATS)[number]["id"]>("monthly");
  const [category, setCategory] = useState("utilities");
  const [buckets, setBuckets] = useState<Bucket[]>(FALLBACK_BUCKETS);
  const [accountId, setAccountId] = useState("acct-checking");
  const idem = useRef("");
  const savingRef = useRef(false);
  const backTimer = useRef<number | null>(null);
  const confirmRef = useRef<HTMLDivElement>(null);
  const blocked = tone === "offline" || tone === "reconnecting" || previewLink === "offline" || previewLink === "reconnecting";

  const query = new URLSearchParams();
  if (asOf) query.set("asOf", asOf);
  const suffix = query.toString() ? `?${query.toString()}` : "";
  const listHref = `/finance/bills${suffix}`;

  const load = useCallback(async () => {
    const showBar = seenRef.current && skeletonRef.current;
    if (showBar) setReloading(true);
    try {
      const listed = await fetch(`/api/finance/bills${suffix}`, { cache: "no-store" });
      if (!listed.ok) throw new Error("bills");
      const body = (await listed.json()) as Snapshot;
      setSnapshot(body);
      seenRef.current = true;
      return body;
    } finally {
      if (showBar) setReloading(false);
    }
  }, [suffix]);

  useEffect(() => {
    if (!overlayOn) return;
    const y = sessionStorage.getItem("joehub.bills.scroll");
    if (y) window.scrollTo(0, Number(y));
    if (selectedId) return;
    const back = sessionStorage.getItem("joehub.bills.return");
    if (!back) return;
    const selector = focusReturnSelector(back);
    const link = selector ? document.querySelector(selector) : null;
    if (link instanceof HTMLElement) link.focus();
    sessionStorage.removeItem("joehub.bills.return");
  }, [overlayOn, selectedId]);

  // The category picker uses the live bucket list, the same one the transaction picker reads.
  useEffect(() => {
    let gone = false;
    void fetch(`/api/finance/buckets${suffix}`, { cache: "no-store" })
      .then((response) => (response.ok ? (response.json() as Promise<{ buckets?: Bucket[] }>) : null))
      .then((body) => {
        const list = Array.isArray(body?.buckets) ? body.buckets.map((item) => ({ slug: item.slug, name: item.name })) : [];
        if (!gone && list.length) setBuckets(list);
      })
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [suffix]);

  useEffect(() => {
    const media = window.matchMedia("(min-width: 1024px)");
    const apply = () => setWide(media.matches);
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, []);

  const failLoad = useCallback(() => {
    if (!navigator.onLine) setTone("offline");
    else setFailed(true);
  }, []);

  useEffect(() => {
    let gone = false;
    void load().catch(() => {
      if (!gone) failLoad();
    });
    return () => {
      gone = true;
    };
  }, [load, failLoad]);

  function retryLoad() {
    setFailed(false);
    restart();
    void load().catch(failLoad);
  }

  useEffect(() => {
    const refresh = async () => {
      setNotice("");
      setTone("reconnecting");
      try {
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
      if (event.key === "Escape" && wide && !confirming && !overlayOn) {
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
  }, [mode, wide, confirming, overlayOn]);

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

  const bills = snapshot?.bills ?? [];
  const accounts = snapshot?.accounts?.length ? snapshot.accounts : [{ id: "acct-checking", name: "Everyday checking" }];
  const selected = bills.find((bill) => bill.id === selectedId) || null;
  const empty = previewEmpty || Boolean(snapshot && (snapshot.empty || bills.length === 0));
  const shownTone = previewLink || tone;
  const amountOk = centsFromInput(amount) != null;
  const canSave = name.trim().length > 0 && amountOk && !saving && !blocked;
  const panelOffline = overlayOn && (overlayHold === "offline" || blocked);

  // A bill whose bucket was removed since keeps showing it while being edited, so the choice is visible.
  const keptBucket = category && !buckets.some((item) => item.slug === category) && selected?.category === category ? [{ slug: category, name: selected.categoryName }] : [];
  const pickerBuckets = [...buckets, ...keptBucket, UNCATEGORIZED];

  function categoryLabel(bill: Bill) {
    return (bill.category && buckets.find((item) => item.slug === bill.category)?.name) || bill.categoryName;
  }

  function clockQuery(path: string) {
    if (!asOf) return path;
    return `${path}${path.includes("?") ? "&" : "?"}asOf=${encodeURIComponent(asOf)}`;
  }

  function openAdd() {
    if (blocked) {
      setNotice("Can’t edit offline");
      return;
    }
    idem.current = crypto.randomUUID();
    setName("");
    setAmount("");
    setDue("");
    setRecurrence("monthly");
    setCategory(buckets.some((item) => item.slug === "utilities") ? "utilities" : "");
    setAccountId(accounts[0]?.id || "acct-checking");
    setError("");
    setConfirming(false);
    setMode("add");
  }

  function openEdit(bill: Bill) {
    if (blocked || overlayHold === "offline") {
      setNotice("Can’t edit offline");
      return;
    }
    setName(bill.name);
    setAmount(bill.amountCents == null ? "" : money(bill.amountCents));
    setDue(bill.dueDate);
    setRecurrence(bill.recurrence);
    setCategory(bill.category || "");
    setAccountId(bill.accountId);
    setError("");
    setConfirming(false);
    window.setTimeout(() => setMode("edit"), 0);
  }

  function closeForm() {
    setMode("");
    setError("");
    setConfirming(false);
  }

  function rememberBill(id: string) {
    if (!overlayOn) return;
    try {
      sessionStorage.setItem("joehub.bills.scroll", String(window.scrollY));
      sessionStorage.setItem("joehub.bills.return", id);
    } catch {
      // Private mode can reject storage. The route still opens.
    }
  }

  function closeOverlay() {
    setMode("");
    setConfirming(false);
    if (!selectedId) return;
    try {
      sessionStorage.setItem("joehub.bills.return", selectedId);
    } catch {
      // The list still opens without restoring focus.
    }
    router.push(listHref);
  }

  async function togglePaid(bill: Bill) {
    if (blocked || overlayHold === "offline") {
      setNotice("Can’t edit offline");
      return;
    }
    setNotice("");
    const response = await fetch(clockQuery(`/api/finance/bills/${bill.id}`), {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ paid: !bill.paid }),
    });
    if (!response.ok) {
      const failed = (await response.json().catch(() => null)) as { detail?: string } | null;
      setNotice(failed?.detail || "Couldn’t update that bill.");
      return;
    }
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
    const cents = centsFromInput(amount);
    if (cents == null) {
      setError("Enter a valid amount.");
      return;
    }
    const dueDate = due || snapshot?.today || "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
      setError("Enter a valid date.");
      return;
    }
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setError("");
    const editing = mode === "edit" && selected;
    const body = {
      name: name.trim(),
      amountCents: cents,
      dueDate,
      recurrence,
      category: category || null,
      accountId,
    };
    const response = await fetch(clockQuery(editing ? `/api/finance/bills/${selected.id}` : "/api/finance/bills"), {
      method: editing ? "PATCH" : "POST",
      headers: { "content-type": "application/json", ...(editing ? {} : { "idempotency-key": idem.current }) },
      body: JSON.stringify(body),
    });
    savingRef.current = false;
    setSaving(false);
    if (!response.ok) {
      const failed = (await response.json().catch(() => null)) as { detail?: string } | null;
      setError(failed?.detail || "Couldn’t save that bill.");
      return;
    }
    const saved = (await response.json()) as Bill;
    closeForm();
    if (!editing) router.push(`/finance/bills/${saved.id}${suffix}`);
    await load();
  }

  async function remove() {
    if (!selected) return;
    if (blocked || overlayHold === "offline") {
      setNotice("Can’t edit offline");
      setConfirming(false);
      return;
    }
    const response = await fetch(clockQuery(`/api/finance/bills/${selected.id}`), { method: "DELETE" });
    if (!response.ok) {
      const failed = (await response.json().catch(() => null)) as { detail?: string } | null;
      setNotice(failed?.detail || "Couldn’t delete that bill.");
      setConfirming(false);
      return;
    }
    setConfirming(false);
    closeForm();
    router.push(listHref);
    await load();
  }

  const form = (
    <form id="bill-form" onSubmit={(event) => void save(event)}>
      <label className="mb-4 block">
        <span className="mb-1.5 block text-body">Name</span>
        <input
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            setError("");
          }}
          onFocus={() => {
            setError((current) => (current === "Name required." ? "" : current));
          }}
          onBlur={() => {
            if (!name.trim()) setError("Name required.");
          }}
          placeholder="Bill name"
          aria-label="Name"
          enterKeyHint="next"
          autoComplete="off"
          data-autofocus="true"
          className="h-[52px] w-full rounded-2xl border border-line bg-surface px-4 text-base text-ink outline-none focus:border-2 focus:border-ink"
        />
      </label>
      <div className="mb-4 grid grid-cols-2 gap-3">
        <label className="min-w-0">
          <span className="mb-1.5 block text-body">Amount</span>
          <input
            value={amount}
            onChange={(event) => {
              setAmount(event.target.value);
              setError("");
            }}
            onBlur={() => {
              if (centsFromInput(amount) == null) setError("Enter a valid amount.");
            }}
            placeholder="$0.00"
            inputMode="decimal"
            enterKeyHint="next"
            className="h-[52px] w-full rounded-2xl border border-line bg-surface px-4 text-base text-ink outline-none focus:border-2 focus:border-ink"
          />
        </label>
        <label className="min-w-0">
          <span className="mb-1.5 block text-body">Due</span>
          <input
            type="date"
            value={due}
            onChange={(event) => setDue(event.target.value)}
            enterKeyHint="done"
            className="h-[52px] w-full rounded-2xl border border-line bg-surface px-4 text-base text-ink outline-none focus:border-2 focus:border-ink"
          />
        </label>
      </div>
      <p className="mb-2 text-body">Repeats</p>
      <div className="mb-4 flex flex-wrap gap-2">
        {REPEATS.map((item) => (
          <button
            key={item.id}
            type="button"
            aria-pressed={recurrence === item.id}
            onClick={() => setRecurrence(item.id)}
            className={`inline-flex min-h-11 items-center rounded-full border px-4 text-body font-medium ${recurrence === item.id ? "border-ink bg-ink text-page" : "border-line text-muted"}`}
          >
            {item.name}
          </button>
        ))}
      </div>
      <p className="mb-2 text-body">Category</p>
      <div className="mb-4 flex flex-wrap gap-2">
        {pickerBuckets.map((item) => (
          <button
            key={item.name}
            type="button"
            aria-pressed={category === item.slug}
            onClick={() => setCategory(item.slug)}
            className={`inline-flex min-h-11 items-center rounded-full border px-4 text-body font-medium ${category === item.slug ? "border-ink bg-ink text-page" : "border-line text-muted"}`}
          >
            {item.name}
          </button>
        ))}
      </div>
      <p className="mb-2 text-body">Paid from</p>
      <div className="flex flex-wrap gap-2">
        {accounts.map((account) => (
          <button
            key={account.id}
            type="button"
            aria-pressed={accountId === account.id}
            onClick={() => setAccountId(account.id)}
            className={`inline-flex min-h-11 items-center rounded-full border px-4 text-body font-medium ${accountId === account.id ? "border-ink bg-ink text-page" : "border-line text-muted"}`}
          >
            {account.name}
          </button>
        ))}
      </div>
      {error ? (
        <p role="alert" className="mt-3 text-body text-finance-dining">
          {error}
        </p>
      ) : null}
    </form>
  );

  const detail = selected ? (
    <div className="min-w-0">
      <p className={`text-title font-medium tabular-nums ${selected.group === "Overdue" ? "text-finance-dining" : ""}`}>{money(selected.amountCents)}</p>
      <p className={`mt-1 text-meta ${selected.group === "Overdue" ? "text-finance-dining" : "text-muted"}`}>{selected.dueLabel}</p>
      <p className="mt-1 text-meta text-muted">
        {categoryLabel(selected)} · {selected.accountName}
      </p>
      <div className="mt-4 flex min-h-14 items-center justify-between gap-3 rounded-[20px] border border-line bg-surface px-4">
        <span className="text-body font-medium">Paid</span>
        <PaidSwitch on={selected.paid} muted={blocked} onToggle={() => void togglePaid(selected)} />
      </div>
      {selected.payments.length ? (
        <>
          <h2 className="mt-5 text-section font-medium">Recent payments</h2>
          <ul>
            {selected.payments.map((payment) => (
              <li key={payment.id} className="flex items-center gap-3 py-2.5">
                <span aria-hidden="true" className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[color-mix(in_srgb,var(--ink)_7%,transparent)] text-muted">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="3" y="6" width="18" height="14" rx="2" />
                    <path d="M16 13h2M3 10h18M6 6V4h11v2" />
                  </svg>
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body font-medium">{payment.accountName}</span>
                  <span className="mt-0.5 block text-meta text-muted">{payment.label}</span>
                </span>
                <span className="shrink-0 text-body font-medium tabular-nums">{money(payment.amountCents)}</span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  ) : null;

  const deleteButton = (
    <button type="button" onClick={() => setConfirming(true)} className="flex min-h-11 w-full items-center text-body text-muted">
      Delete
    </button>
  );

  const panelHold = overlayOn ? overlayHold : "";
  const offlineBanner = panelOffline ? (
    <p role="status" data-state="offline" className="mt-4 rounded-2xl bg-table-header px-4 py-3 text-left text-body text-ink dark:bg-white/10">
      You are offline.
    </p>
  ) : null;
  const overlayBody = panelHold === "error" ? (
    <LoadError onRetry={() => void load()} />
  ) : panelHold === "skel" ? (
    <div data-skeleton="bill" aria-busy="true" className="px-5 py-4">
      <TextLine height={24} width={150} />
      <TextLine height={12} width={180} className="mt-3" />
      <TextLine height={12} width={140} className="mt-3" />
      <div className="mt-4 flex items-center justify-between">
        <TextLine height={13} width={48} />
        <TextLine height={24} width={51} />
      </div>
    </div>
  ) : mode ? (
    <div className="px-5 py-4">
      {form}
      {mode === "edit" ? (
        <button type="button" disabled={panelOffline} onClick={() => { if (!panelOffline) setConfirming(true); }} className="mt-2 flex min-h-11 items-center text-body font-medium" style={{ color: "var(--ink)", opacity: panelOffline ? 0.4 : 1 }}>
          Delete
        </button>
      ) : null}
    </div>
  ) : selected ? (
    <div className="px-5 py-4">
      <p className={`text-title font-medium tabular-nums ${selected.group === "Overdue" ? "text-finance-dining" : ""}`}>{money(selected.amountCents)}</p>
      <p className={`mt-1 text-meta ${selected.group === "Overdue" ? "text-finance-dining" : "text-muted"}`}>{selected.dueLabel}</p>
      <p className="mt-1 text-meta text-muted">
        {categoryLabel(selected)} · {selected.accountName}
      </p>
      <div className="mt-4 flex min-h-14 items-center justify-between gap-3 rounded-[20px] border border-line px-4">
        <span className="text-body font-medium">Paid</span>
        <PaidSwitch on={selected.paid} muted={blocked} disabled={panelOffline} onToggle={() => void togglePaid(selected)} />
      </div>
      {panelHold === "empty" ? <p className="py-6 text-body text-muted" data-state="empty">No payments.</p> : null}
      {panelHold !== "empty" && selected.payments.length ? (
        <>
          <h2 className="mt-5 text-section font-medium">Recent payments</h2>
          <ul>
            {selected.payments.map((payment) => (
              <li key={payment.id} className="flex items-center gap-3 py-2.5">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body font-medium">{payment.accountName}</span>
                  <span className="mt-0.5 block text-meta text-muted">{payment.label}</span>
                </span>
                <span className="shrink-0 text-body font-medium tabular-nums">{money(payment.amountCents)}</span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {offlineBanner}
    </div>
  ) : (
    <p className="px-5 py-16 text-center text-body text-muted">Select a bill</p>
  );

  const panelAction = mode ? (
    <button type="submit" form="bill-form" disabled={!canSave} className="inline-flex h-11 min-w-11 items-center justify-center bg-transparent p-0 disabled:opacity-50">
      <span className="inline-flex h-8 items-center justify-center rounded-xl bg-brand px-3.5 text-body font-medium text-on-brand">Save</span>
    </button>
  ) : selected ? (
    <button type="button" disabled={panelOffline} aria-disabled={panelOffline || undefined} onClick={() => openEdit(selected)} className={`inline-flex h-11 items-center px-2 text-body font-medium ${panelOffline ? "text-muted opacity-50" : "text-finance-primary"}`}>
      Edit
    </button>
  ) : null;

  return (
    <main className="finance-type min-w-0 text-ink" data-ready={showError ? "error" : snapshot && !(skeletonOn && phase === "skeleton" && hold !== "skel") ? "true" : undefined} data-bills={empty ? "empty" : "list"}>
      {shownTone === "offline" && snapshot?.updatedAt ? (
        <p role="status" data-offline="true" data-link="offline" className="mx-4 mt-3 rounded-2xl border border-line bg-surface px-3.5 py-3 text-ink">
          <span className="block text-body font-medium">Offline</span>
          <span className="mt-0.5 block text-meta text-muted">Last updated {stamp(snapshot.updatedAt)} America/Detroit</span>
        </p>
      ) : null}
      {shownTone === "reconnecting" ? (
        <p role="status" data-offline="true" data-link="reconnecting" className="mx-4 mt-3 rounded-2xl border border-[color-mix(in_srgb,var(--warn)_35%,transparent)] bg-[color-mix(in_srgb,var(--warn)_14%,var(--surface))] px-3.5 py-3 text-body font-medium text-ink">
          Reconnecting…
        </p>
      ) : null}
      {shownTone === "back" ? (
        <p role="status" data-link="back" className="mx-4 mt-3 flex items-center justify-between gap-3 rounded-2xl border border-line bg-surface px-3.5 py-3 text-body font-medium text-ink">
          <span>Back online</span>
          <button type="button" className="min-h-11 px-2 text-meta font-medium text-muted" onClick={() => setTone("")}>
            Dismiss
          </button>
        </p>
      ) : null}
      {notice ? (
        <p role="status" className="mx-4 mt-3 text-body">
          {notice}
        </p>
      ) : null}

      {wide || !selected || overlayOn ? (
        <>
          <header className="relative flex items-center justify-between px-5 pt-2">
            {showBar ? <RefreshBar /> : null}
            <div>
              <p className="text-meta text-muted"><Wordmark /></p>
              <h1 className="text-title font-medium">Bills</h1>
            </div>
            <button type="button" aria-label="Add a bill" onClick={openAdd} className={`min-h-11 min-w-11 px-2 text-body font-medium text-finance-primary ${blocked ? "opacity-40" : ""}`}>
              Add
            </button>
          </header>
          <div className="mt-3">
            <FinanceTabs />
          </div>
        </>
      ) : (
        <header className="flex items-center gap-1 px-2 pt-2">
          <Link href={listHref} aria-label="Back" className="inline-flex h-11 w-11 shrink-0 items-center justify-center">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M15 18l-6-6 6-6" />
            </svg>
          </Link>
          <h1 className="min-w-0 flex-1 truncate text-title font-medium">{selected.name}</h1>
          <button type="button" onClick={() => openEdit(selected)} className={`min-h-11 px-3 text-body font-medium text-finance-primary ${blocked ? "opacity-40" : ""}`}>
            Edit
          </button>
        </header>
      )}

      <div className={wide ? "mt-3 flex min-w-0 items-start gap-4 px-4" : ""}>
        {wide || !selected || overlayOn ? (
          <div className="min-w-0 flex-1">
            {showError ? <LoadError onRetry={retryLoad} /> : null}
            {showEmptyHold ? <p className="px-5 py-16 text-center text-body" data-state="empty">No bills.</p> : null}
            {bones && !showError && !showEmptyHold ? <BillsSkeleton /> : null}
            {!snapshot && !skeletonOn ? <p className="px-5 py-8 text-body text-muted">Loading bills…</p> : null}
            {snapshot && !bones && !showError && !showEmptyHold && empty ? (
              <div className="reveal px-5 py-16 text-center">
                <p className="text-section font-medium">No upcoming bills</p>
                <button type="button" onClick={openAdd} className="mx-auto mt-5 inline-flex min-h-12 min-w-[200px] items-center justify-center rounded-xl bg-brand px-4 text-body font-medium text-on-brand">
                  Add a bill
                </button>
              </div>
            ) : null}
            {snapshot && !empty && !bones && !showError && !showEmptyHold
              ? GROUPS.map((group) => {
                  const rows = bills.filter((bill) => bill.group === group);
                  if (!rows.length) return null;
                  return (
                    <section key={group} className="reveal" data-reveal="bills">
                      <h2 className={`${wide ? "px-1" : "px-5"} pt-5 text-section font-medium`}>{group}</h2>
                      <ul className={`${wide ? "" : "mx-4"} mt-2 overflow-hidden rounded-[20px] border border-line bg-surface shadow-raised`}>
                        {rows.map((bill, index) => (
                          <li key={bill.id}>
                            {index > 0 ? <span aria-hidden="true" className="mx-4 block h-px bg-tab-line" /> : null}
                            <div className={`flex min-h-16 items-center gap-3 px-4 py-2.5 ${overlayOn && bill.id === selectedId ? "row-selected" : ""}`}>
                            <Link href={`/finance/bills/${bill.id}${suffix}`} onClick={() => rememberBill(bill.id)} aria-current={overlayOn && bill.id === selectedId ? "true" : undefined} className="flex min-w-0 flex-1 items-center gap-3">
                              <CategoryMark category={bill.category} />
                              <span className="min-w-0 flex-1">
                                <span className="block truncate text-body font-medium">{bill.name}</span>
                                <span className={`mt-0.5 block text-meta ${bill.group === "Overdue" ? "text-finance-dining" : "text-muted"}`}>{bill.dueLabel}</span>
                              </span>
                            </Link>
                            <span className="flex shrink-0 flex-col items-end gap-1.5">
                              <span className={`text-body font-medium tabular-nums ${bill.group === "Overdue" ? "text-finance-dining" : ""}`}>{money(bill.amountCents)}</span>
                              <PaidSwitch on={bill.paid} muted={blocked} onToggle={() => void togglePaid(bill)} />
                            </span>
                            </div>
                          </li>
                        ))}
                      </ul>
                    </section>
                  );
                })
              : null}
          </div>
        ) : (
          <div className="px-5 pt-3">{detail}</div>
        )}

        {wide && overlayOn && (selected || mode) ? (
          <OverlayPanel
            wide
            depth={mode ? 1 : 0}
            title={mode ? (mode === "edit" ? "Edit bill" : "Add a bill") : selected?.name || "Bill"}
            onClose={selected ? closeOverlay : closeForm}
            onBack={mode && selected ? closeForm : undefined}
            form={Boolean(mode)}
            confirming={confirming}
            slim={Boolean(mode)}
            sheet={Boolean(mode)}
            action={panelAction}
          >
            {overlayBody}
          </OverlayPanel>
        ) : wide && overlayOn ? (
          <aside className="sticky top-2 w-[440px] shrink-0">
            <div className="flex min-h-[520px] items-center justify-center rounded-[20px] border border-line bg-surface p-8">
              <p className="text-body text-muted">Select a bill</p>
            </div>
          </aside>
        ) : wide ? (
          <aside className="sticky top-2 w-[420px] shrink-0">
            {mode === "add" || (mode === "edit" && selected) ? (
              <div className="overflow-hidden rounded-[20px] border border-line bg-surface shadow-2xl">
                <div className="flex items-center gap-1 border-b border-line px-1 py-1">
                  <button type="button" onClick={closeForm} className="inline-flex min-h-11 items-center px-3 text-body text-muted">
                    Cancel
                  </button>
                  <h2 className="min-w-0 flex-1 truncate text-center text-section font-medium">{mode === "edit" ? "Edit bill" : "Add a bill"}</h2>
                  <button type="submit" form="bill-form" disabled={!canSave} className="inline-flex min-h-11 items-center justify-center rounded-xl bg-brand px-3 text-body font-medium text-on-brand disabled:opacity-50">
                    Save
                  </button>
                </div>
                <div className="px-5 py-4">{form}</div>
                {mode === "edit" ? <div className="px-5 pb-4">{deleteButton}</div> : null}
              </div>
            ) : selected ? (
              <div className="rounded-[20px] border border-line bg-surface p-5">
                <div className="flex items-center justify-between gap-3">
                  <h2 className="min-w-0 truncate text-section font-medium">{selected.name}</h2>
                  <button type="button" onClick={() => openEdit(selected)} className={`min-h-11 px-3 text-body font-medium text-finance-primary ${blocked ? "opacity-40" : ""}`}>
                    Edit
                  </button>
                </div>
                <div className="mt-3">{detail}</div>
              </div>
            ) : (
              <div className="flex min-h-[520px] items-center justify-center rounded-[20px] border border-line bg-surface p-8">
                <p className="text-body text-muted">Select a bill</p>
              </div>
            )}
          </aside>
        ) : null}
      </div>

      {overlayOn && !wide && (selected || mode) ? (
        <OverlayPanel
          wide={false}
          depth={mode ? 1 : 0}
          title={mode ? (mode === "edit" ? "Edit bill" : "Add a bill") : selected?.name || "Bill"}
          onClose={selected ? closeOverlay : closeForm}
          onBack={mode && selected ? closeForm : undefined}
          form={Boolean(mode)}
          confirming={confirming}
          slim={Boolean(mode)}
          sheet={Boolean(mode)}
          action={panelAction}
        >
          {overlayBody}
        </OverlayPanel>
      ) : null}

      {!overlayOn && !wide && mode ? (
        <Sheet
          title={mode === "edit" ? "Edit bill" : "Add a bill"}
          formId="bill-form"
          saveDisabled={!canSave}
          onClose={closeForm}
          footer={mode === "edit" ? deleteButton : null}
        >
          {form}
        </Sheet>
      ) : null}

      {overlayOn && confirming ? (
        <div ref={confirmRef}>
          <ConfirmDialog title="Delete this bill?" onCancel={() => setConfirming(false)} onConfirm={() => void remove()} />
        </div>
      ) : null}

      {!overlayOn && confirming ? (
        <div className="scrim scrim-enter fixed inset-0 z-50 flex items-end justify-center p-4 sm:items-center">
          <div ref={confirmRef} role="alertdialog" aria-modal="true" aria-labelledby="delete-bill-title" className="dialog-enter w-full max-w-sm rounded-[20px] bg-surface p-5 shadow-overlay">
            <h2 id="delete-bill-title" className="text-section font-medium">
              Delete this bill?
            </h2>
            <button type="button" onClick={() => void remove()} className="mt-4 flex min-h-12 w-full items-center justify-center rounded-xl bg-warn text-body font-medium text-on-warn">
              Delete
            </button>
            <button type="button" onClick={() => setConfirming(false)} className="mt-2 flex min-h-12 w-full items-center justify-center rounded-xl border border-[#C9CEC8] bg-surface text-body font-medium">
              Cancel
            </button>
          </div>
        </div>
      ) : null}
    </main>
  );
}
