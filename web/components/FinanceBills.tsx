"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { billMoney } from "../lib/bills.mjs";
import { billDay, billLine, billSection, billsDueLine, billsView } from "../lib/bills-view.mjs";
import { focusReturnSelector, readOverlayHold } from "../lib/overlay-motion.mjs";
import { readSkeletonHold } from "../lib/skeleton-gate.mjs";
import { BillsSkeleton, LoadError, RefreshBar, TextLine } from "./Skeleton";
import { useSkeletonPhase } from "./SkeletonHold";
import { useOverlayHolds, useSkeletonHolds, useSkeletons } from "./LivePages";
import { DeleteRow, FactRow, FieldGroup } from "./FieldGroup";
import { FinanceTabs } from "./FinanceTabs";
import { Icon } from "./Icon";
import { ConfirmDialog, OverlayPanel } from "./OverlayPanel";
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
  paidOn?: string | null;
  group: string;
  overdueDays?: number;
  dueLabel: string;
  payments: Payment[];
};
type AccountOption = { id: string; name: string };
type Snapshot = { updatedAt: string | null; empty?: boolean; today?: string; bills: Bill[]; accounts: AccountOption[] };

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

function wholeDollars(cents: number) {
  return `${cents < 0 ? "−" : ""}$${Math.trunc(Math.abs(cents) / 100).toLocaleString("en-US")}`;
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

const REPEAT_LABEL: Record<string, string> = { monthly: "Monthly", weekly: "Weekly", yearly: "Yearly" };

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

/** The row's quiet paid check: one tap marks the bill paid (it moves to Paid) or back. Ink when on, like a done task. */
function PaidCheck({ bill, muted, onToggle }: { bill: Bill; muted: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={bill.paid}
      aria-label={`${bill.name} paid`}
      aria-disabled={muted || undefined}
      data-paid-check={bill.id}
      onClick={(event) => {
        event.preventDefault();
        onToggle();
      }}
      className={`-ml-2.5 inline-flex h-11 w-11 shrink-0 items-center justify-center ${muted ? "opacity-40" : ""}`}
    >
      <span className={`grid h-[22px] w-[22px] place-items-center rounded-full border-[1.5px] ${bill.paid ? "border-ink bg-ink text-page" : "border-muted"}`}>
        {bill.paid ? <Icon name="check" size={14} /> : null}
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
  const togglingRef = useRef(new Set<string>());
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
    const y = sessionStorage.getItem("joehub.bills.scroll");
    if (y) window.scrollTo(0, Number(y));
    if (selectedId) return;
    const back = sessionStorage.getItem("joehub.bills.return");
    if (!back) return;
    const selector = focusReturnSelector(back);
    const link = selector ? document.querySelector(selector) : null;
    if (link instanceof HTMLElement) link.focus();
    sessionStorage.removeItem("joehub.bills.return");
  }, [selectedId]);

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
    return () => window.clearTimeout(timer);
  }, [mode]);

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
  const panelOffline = overlayHold === "offline" || blocked;
  const today = snapshot?.today || "";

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
    // A quick double tap sends one change, not a paid-then-unpaid pair.
    if (togglingRef.current.has(bill.id)) return;
    togglingRef.current.add(bill.id);
    setNotice("");
    try {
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
    } catch {
      setNotice("Couldn’t update that bill.");
    } finally {
      togglingRef.current.delete(bill.id);
    }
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
        <p role="alert" className="mt-3 text-body text-warn">
          {error}
        </p>
      ) : null}
    </form>
  );

  const panelHold = overlayHold;
  const offlineBanner = panelOffline ? (
    <p role="status" data-state="offline" className="mt-4 rounded-2xl bg-table-header px-4 py-3 text-left text-body text-ink dark:bg-white/10">
      You are offline.
    </p>
  ) : null;
  const selectedOverdue = Boolean(selected && !selected.paid && selected.group === "Overdue");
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
      {mode === "edit" ? <DeleteRow onClick={() => { if (!panelOffline) setConfirming(true); }} disabled={panelOffline} /> : null}
    </div>
  ) : selected ? (
    <div className="px-5 py-4" data-bill-detail={selected.id}>
      <p className="text-title font-medium tabular-nums">{money(selected.amountCents)}</p>
      <p className="mt-1 text-meta text-muted">
        {selected.paid ? (selected.paidOn ? `Paid ${billDay(selected.paidOn, today)}` : "Paid") : selectedOverdue ? (
          <span className="text-warn" data-overdue="true">{selected.overdueDays === 1 ? "1 day overdue" : `${selected.overdueDays || 0} days overdue`}</span>
        ) : (
          billSection(selected, today)
        )}
      </p>
      <FieldGroup label="facts" className="mt-4">
        <FactRow icon="calendar" label="Due" fact="due">
          {billDay(selected.dueDate, today)}
        </FactRow>
        <FactRow icon="subscriptions" label="Repeats" fact="repeats">
          {REPEAT_LABEL[selected.recurrence] || "Monthly"}
        </FactRow>
        <FactRow icon="hash" label="Category" fact="category">
          <span className="truncate">{categoryLabel(selected)}</span>
        </FactRow>
        <FactRow icon="finance" label="Paid from" fact="account">
          <span className="truncate">{selected.accountName || "—"}</span>
        </FactRow>
      </FieldGroup>
      <FieldGroup label="paid" className="mt-4">
        <div className="flex min-h-14 items-center justify-between gap-3 px-4">
          <span className="text-body font-medium">Paid</span>
          <PaidSwitch on={selected.paid} muted={blocked} disabled={panelOffline} onToggle={() => void togglePaid(selected)} />
        </div>
      </FieldGroup>
      {panelHold === "empty" ? <p className="py-6 text-body text-muted" data-state="empty">No payments.</p> : null}
      {panelHold !== "empty" && selected.payments.length ? (
        <>
          <h2 className="mt-6 text-meta text-muted">Recent payments</h2>
          <ul className="mt-1 border-t border-line">
            {selected.payments.map((payment) => (
              <li key={payment.id} className="flex min-h-14 items-center gap-3 border-b border-line py-2.5">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body">{payment.accountName}</span>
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
    <p className="px-5 py-16 text-center text-body text-muted">That bill is not here.</p>
  );

  const panelAction = mode ? (
    <button type="submit" form="bill-form" disabled={!canSave} className="inline-flex h-11 min-w-11 items-center justify-center bg-transparent p-0 disabled:opacity-50">
      <span className="inline-flex h-8 items-center justify-center rounded-xl bg-brand px-3.5 text-body font-medium text-on-brand">Save</span>
    </button>
  ) : selected ? (
    <button type="button" disabled={panelOffline} aria-disabled={panelOffline || undefined} onClick={() => openEdit(selected)} className={`inline-flex h-11 items-center px-2 text-body font-medium ${panelOffline ? "text-muted opacity-50" : "text-accent"}`}>
      Edit
    </button>
  ) : null;

  const panelOpen = Boolean(selected || mode);
  const view = billsView(bills, today);
  const showList = Boolean(snapshot) && !empty && !bones && !showError && !showEmptyHold;

  // One kind of row: the paid check, then name and amount, one muted line, chevron. The row opens the bill's panel.
  function billRow(bill: Bill) {
    const current = bill.id === selectedId;
    return (
      <li key={bill.id} className={`flex items-center border-b border-line ${current ? "row-selected -mx-3 rounded-xl px-3" : ""}`}>
        <PaidCheck bill={bill} muted={blocked} onToggle={() => void togglePaid(bill)} />
        <Link
          href={`/finance/bills/${bill.id}${suffix}`}
          data-bill-row={bill.id}
          onClick={() => rememberBill(bill.id)}
          aria-current={current ? "true" : undefined}
          className="flex min-h-[64px] min-w-0 flex-1 items-center gap-3 py-3 text-ink hover:text-ink focus:text-ink"
        >
          <span className="min-w-0 flex-1">
            <span className="flex items-baseline justify-between gap-3">
              <span className={`min-w-0 truncate text-body ${bill.paid ? "text-muted" : "text-ink"}`}>{bill.name}</span>
              <span className={`shrink-0 text-body font-medium tabular-nums ${bill.paid ? "text-muted" : ""}`}>{money(bill.amountCents)}</span>
            </span>
            <span className="mt-0.5 block truncate text-meta text-muted" data-bill-line="">
              {billLine(bill, today, categoryLabel(bill))}
            </span>
          </span>
          <Icon name="chevron" size={16} className="shrink-0 text-inactive" />
        </Link>
      </li>
    );
  }

  return (
    <main className="finance-type relative mx-auto w-full min-w-0 max-w-[1080px] text-ink" data-ready={showError ? "error" : snapshot && !(skeletonOn && phase === "skeleton" && hold !== "skel") ? "true" : undefined} data-bills={empty ? "empty" : "list"} data-layout={wide ? "panel" : "sheet"}>
      <header className="relative flex items-center justify-between px-5 pt-2 lg:max-w-[600px]">
        {showBar ? <RefreshBar /> : null}
        <div>
          <p className="text-meta text-muted"><Wordmark /></p>
          <h1 className="text-title font-medium">Finance</h1>
        </div>
        <button type="button" aria-label="Add a bill" aria-disabled={blocked || undefined} onClick={openAdd} className={`min-h-11 min-w-11 px-2 text-body font-medium ${blocked ? "text-muted opacity-50" : "text-accent"}`}>
          Add
        </button>
      </header>
      <div className="mt-3">
        <FinanceTabs />
      </div>

      <div className={wide && panelOpen ? "flex min-w-0 items-start gap-6" : "min-w-0"}>
        <div className="min-w-0 flex-1 pb-10 lg:max-w-[600px]">
          {shownTone === "offline" && snapshot?.updatedAt ? (
            <p role="status" data-offline="true" data-link="offline" className="mx-5 mt-3 rounded-2xl border border-line bg-surface px-3.5 py-3 text-ink">
              <span className="block text-body font-medium">Offline</span>
              <span className="mt-0.5 block text-meta text-muted">Last updated {stamp(snapshot.updatedAt)} America/Detroit</span>
            </p>
          ) : null}
          {shownTone === "reconnecting" ? (
            <p role="status" data-offline="true" data-link="reconnecting" className="mx-5 mt-3 rounded-2xl border border-[color-mix(in_srgb,var(--warn)_35%,transparent)] bg-[color-mix(in_srgb,var(--warn)_14%,var(--surface))] px-3.5 py-3 text-body font-medium text-ink">
              Reconnecting…
            </p>
          ) : null}
          {shownTone === "back" ? (
            <p role="status" data-link="back" className="mx-5 mt-3 flex items-center justify-between gap-3 rounded-2xl border border-line bg-surface px-3.5 py-3 text-body font-medium text-ink">
              <span>Back online</span>
              <button type="button" className="min-h-11 px-2 text-meta font-medium text-muted" onClick={() => setTone("")}>
                Dismiss
              </button>
            </p>
          ) : null}
          {notice ? (
            <p role="status" className="mx-5 mt-3 text-body">
              {notice}
            </p>
          ) : null}

          {showError ? <LoadError onRetry={retryLoad} /> : null}
          {showEmptyHold ? <p className="px-5 py-16 text-center text-body" data-state="empty">No bills.</p> : null}
          {bones && !showError && !showEmptyHold ? <BillsSkeleton /> : null}
          {!snapshot && !skeletonOn ? <p className="px-5 py-8 text-body text-muted">Loading bills…</p> : null}
          {snapshot && !bones && !showError && !showEmptyHold && empty ? (
            <div className="reveal px-5 py-16 text-center" data-state="empty">
              <p className="text-section font-medium">No upcoming bills</p>
              <button type="button" onClick={openAdd} className="mx-auto mt-5 inline-flex min-h-12 min-w-[200px] items-center justify-center rounded-xl bg-brand px-4 text-body font-medium text-on-brand">
                Add a bill
              </button>
            </div>
          ) : null}
          {showList ? (
            <div className="reveal px-5" data-reveal="bills">
              <section className="pt-6" data-headline="due" data-due={view.due.dueCents} data-overdue={view.due.overdueCents} data-week={view.due.weekCents} data-later-month={view.laterMonthCents}>
                <p className="text-meta text-muted">Due this week</p>
                <p className="mt-2 leading-none tabular-nums text-ink">
                  <span className="text-ui-40 tracking-tight">{wholeDollars(view.due.dueCents)}</span>
                  <span className="text-section text-muted">.{String(view.due.dueCents % 100).padStart(2, "0")}</span>
                </p>
                <p className="mt-2 text-meta text-muted tabular-nums" data-reconcile="true">
                  {billsDueLine(view, money)}
                </p>
                {view.due.overdue ? (
                  <p className="mt-1 text-meta text-warn" data-overdue-summary={view.due.overdue}>
                    {view.due.overdue === 1 ? "1 bill" : `${view.due.overdue} bills`} overdue{view.oldestOverdue ? ` since ${billDay(view.oldestOverdue, today)}` : ""}
                  </p>
                ) : null}
              </section>
              {view.sections.map((section) => (
                <section key={section.name} className="mt-7" data-group={section.name} data-group-total={section.totalCents}>
                  <h2 className="flex items-baseline justify-between gap-3 text-meta text-muted">
                    <span>{section.name}</span>
                    <span className="tabular-nums">{money(section.totalCents)}</span>
                  </h2>
                  {section.name === "Paid" ? <p className="text-meta text-muted">Not counted above</p> : null}
                  <ul className="mt-1 border-t border-line">{section.bills.map((bill) => billRow(bill as Bill))}</ul>
                </section>
              ))}
            </div>
          ) : null}
        </div>

        {wide && panelOpen ? (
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
        ) : null}
      </div>

      {!wide && panelOpen ? (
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

      {confirming ? (
        <div ref={confirmRef}>
          <ConfirmDialog title="Delete this bill?" onCancel={() => setConfirming(false)} onConfirm={() => void remove()} />
        </div>
      ) : null}
    </main>
  );
}
