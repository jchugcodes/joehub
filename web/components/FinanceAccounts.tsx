"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { CategoryMark } from "./CategoryMark";
import { FinanceTabs } from "./FinanceTabs";
import { Icon } from "./Icon";
import { useOverlayHolds, useOverlays, useProductionNav, useSkeletonHolds, useSkeletons } from "./LivePages";
import { ConfirmDialog, OverlayPanel } from "./OverlayPanel";
import { useSkeletonPhase } from "./SkeletonHold";
import { AccountsSkeleton, LoadError, TextLine } from "./Skeleton";
import { Sheet } from "./Sheet";
import { accountUrls, clearAccountWarm, prefetchAccount, warmGet } from "../lib/account-warm.mjs";
import { accountsView, staleSummary } from "../lib/accounts-view.mjs";
import { FINANCE_TABS } from "../lib/live-pages.mjs";
import { focusReturnSelector, readOverlayHold } from "../lib/overlay-motion.mjs";
import { readSkeletonHold } from "../lib/skeleton-gate.mjs";
import { Wordmark } from "./Brand";

type Account = {
  id: string;
  name: string;
  type: string;
  source: "ledger" | "manual";
  balanceCents: number;
  institution?: string;
  hiddenFromNetWorth: boolean;
  estimate?: boolean;
  stale: boolean;
  group: string;
  balanceAsOf: string | null;
};

type Snapshot = {
  netWorthCents: number | null;
  assetsCents: number | null;
  liabilitiesCents: number | null;
  updatedAt: string | null;
  empty?: boolean;
  accounts: Account[];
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

function signed(cents: number) {
  return `${cents < 0 ? "−" : "+"}${money(cents)}`;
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
  if (!Number.isSafeInteger(cents) || cents > 100_000_000) return null;
  return cents;
}

function sourceLine(account: Account) {
  const source = account.source === "ledger" ? "Ledger" : "Manual";
  return account.institution ? `${account.institution} · ${source}` : source;
}

/** A row's one muted line: institution, Ledger or Manual, est., and the as-of date when it matters. Stale stays muted here; one warn line under the headline sums it up. */
function RowNote({ account }: { account: Account }) {
  const parts = [account.institution || "", account.source === "ledger" ? "Ledger" : "Manual"];
  if (account.estimate) parts.push("est.");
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

function HideSwitch({ on, disabled, onToggle }: { on: boolean; disabled: boolean; onToggle: () => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label="Hide from net worth" disabled={disabled} onClick={onToggle} className="inline-flex min-h-11 min-w-11 items-center justify-end disabled:opacity-40">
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
  const skeletonOn = useSkeletons();
  const holdsOn = useSkeletonHolds();
  const hold = readSkeletonHold(search, holdsOn);
  const overlayOn = useOverlays();
  const overlayHold = readOverlayHold(search, useOverlayHolds());
  const [txnId, setTxnId] = useState("");
  const previewEmpty = search.get("view") === "empty" || hold === "empty";
  const previewLink = search.get("link") || "";
  const production = useProductionNav();
  const debtsTab = FINANCE_TABS.find((tab) => tab.href === "/finance/debts");
  const debtsLinked = Boolean(debtsTab && (production ? debtsTab.live : debtsTab.shipped));
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [failed, setFailed] = useState(false);
  const [rows, setRows] = useState<Txn[]>([]);
  const [wide, setWide] = useState(false);
  const [tone, setTone] = useState("");
  const [notice, setNotice] = useState("");
  const [hideError, setHideError] = useState("");
  const [mode, setMode] = useState<"" | "add" | "edit">("");
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [type, setType] = useState<(typeof TYPES)[number]>("checking");
  const [balance, setBalance] = useState("");
  const [institution, setInstitution] = useState("");
  const [hideDraft, setHideDraft] = useState(false);
  const idem = useRef("");
  const savingRef = useRef(false);
  const backTimer = useRef<number | null>(null);
  const confirmRef = useRef<HTMLDivElement>(null);
  const formDomId = useId();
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
  const { phase, restart } = useSkeletonPhase(skeletonOn, hold, pending, Boolean(snapshot) || hold === "empty", failed && !snapshot);
  const bones = skeletonOn && (hold === "skel" || phase === "skeleton");
  const showList = Boolean(snapshot) && !bones && hold !== "error";

  useEffect(() => {
    const media = window.matchMedia("(min-width: 1024px)");
    const apply = () => setWide(media.matches);
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, []);

  useEffect(() => {
    if (!overlayOn) return;
    const y = sessionStorage.getItem("joehub.accounts.scroll");
    if (y) window.scrollTo(0, Number(y));
    if (selectedId) return;
    const back = sessionStorage.getItem("joehub.accounts.return");
    if (!back) return;
    const selector = focusReturnSelector(back);
    const link = selector ? document.querySelector(selector) : null;
    if (link instanceof HTMLElement) link.focus();
    sessionStorage.removeItem("joehub.accounts.return");
  }, [overlayOn, selectedId]);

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
  const balanceOk = centsFromInput(balance) != null;
  const canSave = name.trim().length > 0 && balanceOk && !saving && !blocked;
  const panelOffline = overlayOn && (overlayHold === "offline" || blocked);

  function openAdd() {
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
    setError("");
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
    setError("");
    // The click that opens edit is still over the header's right edge, where Save
    // appears. Wait until that click finishes so it does not submit the form.
    window.setTimeout(() => setMode("edit"), 0);
  }

  function closeForm() {
    setMode("");
    setError("");
    setConfirming(false);
  }

  function rememberAccount(id: string) {
    if (!overlayOn) return;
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
    if (cents == null) {
      setError("Enter a valid balance.");
      return;
    }
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setError("");
    const body = { name: name.trim(), type, balanceCents: cents, institution: institution.trim(), hiddenFromNetWorth: hideDraft };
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

  async function remove() {
    if (!selected || selected.source !== "manual" || blocked || overlayHold === "offline") return;
    const response = await fetch(`/api/finance/accounts/${selected.id}`, { method: "DELETE" });
    if (!response.ok) {
      setConfirming(false);
      setNotice("Couldn’t delete that account.");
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
          placeholder="Account name"
          autoComplete="off"
          inputMode="text"
          enterKeyHint="next"
          data-autofocus="true"
          className="h-[52px] w-full rounded-2xl border border-line bg-surface px-4 text-base text-ink outline-none focus:border-2 focus:border-ink"
        />
      </label>
      <p className="mb-2 text-body">Type</p>
      <div className="flex flex-wrap gap-2">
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
          <span className="mb-1.5 block text-body">Balance</span>
          <input
          value={balance}
          onChange={(event) => setBalance(event.target.value)}
          onBlur={() => {
            if (balance.trim() && centsFromInput(balance) == null) setError("Enter a valid balance.");
          }}
          placeholder="$0.00"
            inputMode="decimal"
            enterKeyHint="next"
            className="h-[52px] w-full rounded-2xl border border-line bg-surface px-4 text-base text-ink outline-none focus:border-2 focus:border-ink"
          />
        </label>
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
      </div>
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

  const detail = selected ? (
    <div className="min-w-0">
      <p className="text-title font-medium tabular-nums">{money(selected.balanceCents)}</p>
      <p className="mt-1 text-meta text-muted">{sourceLine(selected)}</p>
      {selected.estimate || selected.stale || (selected.type === "loan" && selected.balanceAsOf) ? (
        <p className="mt-2">
          {selected.estimate ? <span className="mr-2 text-meta text-muted">est.</span> : null}
          {selected.stale ? <span className="text-meta text-warn">Stale</span> : null}
          {selected.balanceAsOf && (selected.stale || LOAN_TYPES.has(selected.type)) ? (
            <span className="ml-2 text-meta text-muted">{LOAN_TYPES.has(selected.type) && !selected.stale ? `As of ${asOfDate(selected.balanceAsOf)}` : stamp(selected.balanceAsOf)}</span>
          ) : null}
        </p>
      ) : null}
      <div className="mt-4 flex min-h-14 items-center justify-between gap-3 rounded-[20px] border border-line bg-surface px-4">
        <span className="text-body font-medium">Hide from net worth</span>
        <HideSwitch on={selected.hiddenFromNetWorth} disabled={blocked} onToggle={() => void toggleHide(selected)} />
      </div>
      {hideError ? (
        <p role="alert" data-hide-error="true" className="mt-2 text-meta text-warn">
          {hideError}
        </p>
      ) : null}
      <h2 className="mt-5 text-section font-medium">Recent</h2>
      {rows.length ? (
        <ul>
          {rows.map((row) => (
            <li key={row.id} className="flex items-center gap-3 py-2.5">
              <CategoryMark category={row.category} type={row.type} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-body font-medium">{row.payee}</span>
                <span className="mt-0.5 block text-meta text-muted">{row.meta}</span>
              </span>
              <span className={`shrink-0 text-body font-medium tabular-nums ${row.amountCents > 0 ? "text-finance-positive" : ""}`}>{signed(row.amountCents)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-body text-muted">No transactions</p>
      )}
    </div>
  ) : null;

  const openTxn = rows.find((row) => row.id === txnId) || null;
  const panelHold = overlayOn ? overlayHold : "";
  const offlineBanner = panelOffline ? (
    <p role="status" data-state="offline" className="mt-4 rounded-2xl bg-table-header px-4 py-3 text-left text-body text-ink dark:bg-white/10">
      You are offline.
    </p>
  ) : null;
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
  ) : mode ? (
    <div className="px-5 py-4">
      {form}
      {mode === "edit" ? (
        <button type="button" disabled={panelOffline} onClick={() => { if (!panelOffline) setConfirming(true); }} className="mt-2 flex min-h-11 items-center text-body font-medium" style={{ color: "var(--ink)", opacity: panelOffline ? 0.4 : 1 }}>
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
      {offlineBanner}
    </div>
  ) : (
    <p className="px-5 py-16 text-center text-body text-muted">Select an account</p>
  );

  const view = accountsView(accounts);
  const stale = staleSummary(accounts);
  const totals = view.totals;
  const panelOpen = Boolean(selected || mode || opening);
  const bannerInset = wide || selected || overlayOn ? "mx-5 mt-3" : "mx-4 mt-3";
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

  // A group: a muted label with its subtotal, then its rows. Loans keep their student-loan link to Debts and stay collapsed when long.
  function groupBlock(name: string, totalCents: number, rowsInGroup: Account[]) {
    const students = name === "Loans" ? rowsInGroup.filter((account) => account.type === "student") : [];
    const linkStudents = debtsLinked && students.length > 1;
    const longLoans = name === "Loans" && !linkStudents && rowsInGroup.length > COLLAPSE_AT;
    const holdsSelection = longLoans && rowsInGroup.some((account) => account.id === selectedId);
    const expanded = !longLoans || Boolean(openGroups.Loans) || holdsSelection;
    const visible = linkStudents ? rowsInGroup.filter((account) => account.type !== "student") : expanded ? rowsInGroup : [];
    const studentTotal = students.reduce((sum, account) => sum + account.balanceCents, 0);
    return (
      <div key={name} data-group={name} data-group-total={totalCents}>
        <h3 className="mt-5 flex items-baseline justify-between gap-3 text-meta text-muted">
          <span>{name}</span>
          <span className="tabular-nums">{money(totalCents)}</span>
        </h3>
        <ul className="mt-1 border-t border-line">
          {linkStudents ? (
            <li>
              <Link href={`/finance/debts${suffix}`} data-student-loans={students.length} className="flex min-h-[64px] items-center gap-3 border-b border-line py-3 text-ink hover:text-ink focus:text-ink">
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline justify-between gap-3">
                    <span className="min-w-0 truncate text-body text-ink">Student loans</span>
                    <span className="shrink-0 text-body font-medium tabular-nums">{money(studentTotal)}</span>
                  </span>
                  <span className="mt-0.5 block text-meta text-muted">{students.length} loans · Debts</span>
                </span>
                <Icon name="chevron" size={16} className="shrink-0 text-inactive" />
              </Link>
            </li>
          ) : null}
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
    <main className="finance-type relative mx-auto w-full min-w-0 max-w-[1080px] text-ink" data-from={fromMore ? "more" : "finance"} data-ready={showList || hold === "empty" ? "true" : skeletonOn && phase === "error" ? "error" : undefined} data-accounts={empty ? "empty" : "list"} data-layout={wide ? "panel" : "sheet"}>
      {wide || !selected || overlayOn ? (
        <>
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
            <button type="button" aria-label="Add a manual account" aria-disabled={blocked || undefined} onClick={openAdd} className={`min-h-11 min-w-11 px-2 text-body font-medium ${blocked ? "text-muted opacity-50" : "text-finance-primary"}`}>
              Add
            </button>
          </header>
          <div className="mt-3">
            <FinanceTabs />
          </div>
        </>
      ) : (
        <header className="flex items-center gap-1 px-2 pt-2">
          <Link href={listHref} aria-label="Back to Accounts" className="inline-flex h-11 w-11 shrink-0 items-center justify-center">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M15 18l-6-6 6-6" />
            </svg>
          </Link>
          <h1 className="min-w-0 flex-1 truncate text-title font-medium">{selected?.name || "Account"}</h1>
          {selected?.source === "manual" ? (
            <button type="button" aria-disabled={blocked || undefined} onClick={() => openEdit(selected)} className={`min-h-11 px-3 text-body font-medium ${blocked ? "text-muted opacity-50" : "text-finance-primary"}`}>
              Edit
            </button>
          ) : null}
        </header>
      )}

      <div className={wide && (panelOpen || !overlayOn) ? "flex min-w-0 items-start gap-6" : "min-w-0"}>
        {wide || !selected || overlayOn ? (
          <div className="min-w-0 flex-1 pb-10 lg:max-w-[600px]">
            {statusBanners}
            {!snapshot && !skeletonOn ? <p className="px-5 py-8 text-body text-muted">Loading accounts…</p> : null}
            {bones && hold !== "empty" ? <AccountsSkeleton /> : null}
            {skeletonOn && !showList && !bones && phase === "error" ? <LoadError onRetry={retryLoad} /> : null}
            {snapshot && empty && !skeletonOn ? (
              <div className="px-5 py-16 text-center">
                <p className="text-section font-medium">No accounts yet</p>
                <button type="button" onClick={openAdd} className="mx-auto mt-5 inline-flex min-h-12 min-w-[200px] items-center justify-center rounded-xl bg-brand px-4 text-body font-medium text-on-brand">
                  Add a manual account
                </button>
              </div>
            ) : null}
            {skeletonOn && (hold === "empty" || (showList && empty)) ? (
              <div className="reveal px-5 py-16 text-center" data-state="empty">
                <p className="text-body">No accounts.</p>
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
                  side.groups.length ? (
                    <section key={side.key} className="mt-8" data-side={side.key} data-side-total={side.totalCents}>
                      <h2 className="flex items-baseline justify-between gap-3 text-section font-medium">
                        <span>{side.label}</span>
                        <span className="tabular-nums">{money(side.totalCents)}</span>
                      </h2>
                      {side.groups.map((group) => groupBlock(group.name, group.totalCents, group.accounts))}
                    </section>
                  ) : null,
                )}
                {view.hidden.accounts.length ? (
                  <section className="mt-8" data-side="hidden" data-side-total={view.hidden.totalCents}>
                    <h2 className="flex items-baseline justify-between gap-3 text-section font-medium text-muted">
                      <span>Hidden</span>
                      <span className="tabular-nums">{money(view.hidden.totalCents)}</span>
                    </h2>
                    <p className="mt-0.5 text-meta text-muted">Not counted in net worth</p>
                    <ul className="mt-2 border-t border-line">{view.hidden.accounts.map((account) => accountRow(account, true))}</ul>
                  </section>
                ) : null}
                {snapshot.updatedAt ? (
                  <p className="mt-6 text-meta text-muted" data-updated="true">
                    Balances as of {stamp(snapshot.updatedAt)}
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : (
          <div className="px-5 pt-3">
            {statusBanners}
            {notice ? <p role="status" className="mt-3 text-body">{notice}</p> : null}
            {detail}
          </div>
        )}

        {wide && overlayOn && (selected || mode || opening) ? (
          <OverlayPanel
            wide
            depth={openTxn || mode ? 1 : 0}
            title={mode ? (mode === "edit" ? "Edit account" : "Add account") : openTxn ? openTxn.payee : selected?.name || "Account"}
            onClose={selected || opening ? closeOverlay : closeForm}
            onBack={openTxn ? () => setTxnId("") : mode && selected ? closeForm : undefined}
            form={Boolean(mode)}
            nested={Boolean(openTxn)}
            confirming={confirming}
            slim={Boolean(mode)}
            sheet={Boolean(mode)}
            action={mode ? (
              <button type="submit" form={formDomId} disabled={!canSave} className="inline-flex h-11 min-w-11 items-center justify-center bg-transparent p-0 disabled:opacity-50">
                <span className="inline-flex h-8 items-center justify-center rounded-xl bg-brand px-3.5 text-body font-medium text-on-brand">Save</span>
              </button>
            ) : selected?.source === "manual" && !openTxn ? (
              <button type="button" disabled={panelOffline} aria-disabled={panelOffline || undefined} onClick={() => openEdit(selected)} className={`inline-flex h-11 items-center px-2 text-body font-medium ${panelOffline ? "text-muted opacity-50" : "text-finance-primary"}`}>
                Edit
              </button>
            ) : null}
          >
            {overlayBody}
          </OverlayPanel>
        ) : wide && !overlayOn ? (
          <aside className="sticky top-2 w-[420px] shrink-0">
            {mode === "add" || mode === "edit" ? (
              <div className="overflow-hidden rounded-[20px] border border-line bg-surface shadow-2xl">
                <div className="flex items-center gap-1 border-b border-line px-1 py-1">
                  <button type="button" onClick={closeForm} className="inline-flex min-h-11 items-center px-3 text-body text-muted">
                    Cancel
                  </button>
                  <h2 className="min-w-0 flex-1 truncate text-center text-section font-medium">{mode === "edit" ? "Edit account" : "Add account"}</h2>
                  <button type="submit" form={formDomId} disabled={!canSave} className="inline-flex min-h-11 items-center justify-center rounded-xl bg-brand px-3 text-body font-medium text-on-brand disabled:opacity-50">
                    Save
                  </button>
                </div>
                <div className="px-5 py-4">{form}</div>
                {mode === "edit" ? (
                  <div className="px-5 pb-4">
                    <button type="button" onClick={() => setConfirming(true)} className="flex min-h-11 w-full items-center text-body text-muted">
                      Delete
                    </button>
                  </div>
                ) : null}
              </div>
            ) : selected ? (
              <div className="rounded-[20px] border border-line bg-surface p-5">
                <div className="flex items-center justify-between gap-3">
                  <h2 className="min-w-0 truncate text-section font-medium">{selected.name}</h2>
                  {selected.source === "manual" ? (
                    <button type="button" aria-disabled={blocked || undefined} onClick={() => openEdit(selected)} className={`min-h-11 px-3 text-body font-medium ${blocked ? "text-muted opacity-50" : "text-finance-primary"}`}>
                      Edit
                    </button>
                  ) : null}
                </div>
                <div className="mt-3">{detail}</div>
              </div>
            ) : (
              <div className="flex min-h-[520px] items-center justify-center rounded-[20px] border border-line bg-surface p-8">
                <p className="text-body text-muted">Select an account</p>
              </div>
            )}
          </aside>
        ) : null}
      </div>

      {overlayOn && !wide && (selected || mode || opening) ? (
        <OverlayPanel
          wide={false}
          depth={openTxn || mode ? 1 : 0}
          title={mode ? (mode === "edit" ? "Edit account" : "Add account") : openTxn ? openTxn.payee : selected?.name || "Account"}
          onClose={selected || opening ? closeOverlay : closeForm}
          onBack={openTxn ? () => setTxnId("") : mode && selected ? closeForm : undefined}
          form={Boolean(mode)}
          nested={Boolean(openTxn)}
          confirming={confirming}
          slim={Boolean(mode)}
          sheet={Boolean(mode)}
          action={mode ? (
            <button type="submit" form={formDomId} disabled={!canSave} className="inline-flex h-11 min-w-11 items-center justify-center bg-transparent p-0 disabled:opacity-50">
              <span className="inline-flex h-8 items-center justify-center rounded-xl bg-brand px-3.5 text-body font-medium text-on-brand">Save</span>
            </button>
          ) : selected?.source === "manual" && !openTxn ? (
            <button type="button" disabled={panelOffline} aria-disabled={panelOffline || undefined} onClick={() => openEdit(selected)} className={`inline-flex h-11 items-center px-2 text-body font-medium ${panelOffline ? "text-muted opacity-50" : "text-finance-primary"}`}>
              Edit
            </button>
          ) : null}
        >
          {overlayBody}
        </OverlayPanel>
      ) : null}

      {!overlayOn && !wide && mode ? (
        <Sheet title={mode === "edit" ? "Edit account" : "Add account"} formId={formDomId} saveDisabled={!canSave} onClose={closeForm} footer={mode === "edit" ? (
          <button type="button" onClick={() => setConfirming(true)} className="flex min-h-11 w-full items-center text-body text-muted">
            Delete
          </button>
        ) : null}>
          {form}
        </Sheet>
      ) : null}

      {overlayOn && confirming ? (
        <div ref={confirmRef}>
          <ConfirmDialog title="Delete this account?" onCancel={() => setConfirming(false)} onConfirm={() => void remove()} />
        </div>
      ) : null}

      {!overlayOn && confirming ? (
        <div className="scrim scrim-enter fixed inset-0 z-50 flex items-end justify-center p-4 sm:items-center">
          <div ref={confirmRef} role="alertdialog" aria-modal="true" aria-labelledby="delete-account-title" className="dialog-enter w-full max-w-sm rounded-[20px] bg-surface p-5 shadow-overlay">
            <h2 id="delete-account-title" className="text-section font-medium">
              Delete this account?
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
