"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Block, LoadError, TextLine } from "./Skeleton";
import { DeleteRow } from "./FieldGroup";
import { ConfirmDialog, OverlayPanel } from "./OverlayPanel";

type Unknown = { kind: string; billId?: string; incomeId?: string; owedId?: string; name: string; detail: string };
type Event = { date: string; kind: string; name: string; billId?: string; incomeId?: string; owedId?: string; amountCents: number; balanceCents: number };
type Income = { id: string; name: string; amountCents: number; nextDate: string; upcoming: string; recurrence: string; accountId: string; accountName: string };
type IncomeList = { income: Income[]; accounts: { id: string; name: string }[] };
const REPEATS = [
  { id: "weekly", name: "Weekly" },
  { id: "biweekly", name: "Every 2 weeks" },
  { id: "monthly", name: "Monthly" },
  { id: "yearly", name: "Yearly" },
];

function centsFromInput(value: string) {
  const text = value.trim().replace(/[$,\s]/g, "");
  if (!/^\d+(\.\d{0,2})?$/.test(text)) return null;
  const [whole, frac = ""] = text.split(".");
  const cents = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  return Number.isSafeInteger(cents) && cents > 0 && cents <= 100_000_000 ? cents : null;
}
export type Forecast = {
  today: string;
  end: string;
  days: number;
  empty: boolean;
  startCents: number | null;
  endCents: number | null;
  asOf: string | null;
  stale: boolean;
  staleAccounts: string[];
  events: Event[];
  lowest: { date: string; balanceCents: number } | null;
  unknowns: Unknown[];
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const ALERT = { color: "var(--chart-negative)" };
const SHOWN = 8;

function day(ymd: string) {
  const [, month, date] = ymd.split("-").map(Number);
  return `${MONTHS[month - 1]} ${date}`;
}

function money(cents: number, signed = false) {
  const sign = cents < 0 ? "−" : signed && cents > 0 ? "+" : "";
  const abs = Math.abs(Math.round(cents));
  const text = abs % 100 ? (abs / 100).toFixed(2) : String(abs / 100);
  const [whole, frac] = text.split(".");
  return `${sign}$${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${frac ? `.${frac}` : ""}`;
}

function asOfLabel(iso: string) {
  return new Intl.DateTimeFormat("en-US", { timeZone: "America/Detroit", month: "short", day: "numeric" }).format(Date.parse(iso));
}

function Loading() {
  return (
    <div className="px-5 py-5" aria-busy="true" data-forecast="loading">
      <TextLine width="30%" />
      <Block width="55%" height={40} className="mt-3" />
      <TextLine width="60%" className="mt-3" />
      <div className="mt-8 space-y-4">
        <Block height={44} />
        <Block height={44} />
        <Block height={44} />
      </div>
    </div>
  );
}

/**
 * The 30-day cashflow panel: where cash lands, the lowest point, what comes in and goes out, what is not counted,
 * and the recurring income Joe entered (FG-2). Add and edit income open as a second view in the same panel,
 * the way Bills' Add and Edit do.
 */
export function ForecastPanel({ wide, asOf, onClose }: { wide: boolean; asOf: string; onClose: () => void }) {
  const [forecast, setForecast] = useState<Forecast | null>(null);
  const [list, setList] = useState<IncomeList | null>(null);
  const [failed, setFailed] = useState(false);
  const [all, setAll] = useState(false);
  const [mode, setMode] = useState<"" | "add" | "edit">("");
  const [editing, setEditing] = useState<Income | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState("");
  const [recurrence, setRecurrence] = useState("biweekly");
  const [accountId, setAccountId] = useState("");
  const savingRef = useRef(false);
  const confirmRef = useRef<HTMLDivElement>(null);
  const suffix = asOf ? `?asOf=${encodeURIComponent(asOf)}` : "";

  const load = useCallback(async () => {
    setFailed(false);
    try {
      const [forecastResponse, incomeResponse] = await Promise.all([
        fetch(`/api/finance/forecast${suffix}`, { cache: "no-store" }),
        fetch(`/api/finance/income${suffix}`, { cache: "no-store" }),
      ]);
      if (!forecastResponse.ok || !incomeResponse.ok) throw new Error("forecast");
      setForecast((await forecastResponse.json()) as Forecast);
      setList((await incomeResponse.json()) as IncomeList);
    } catch {
      setFailed(true);
    }
  }, [suffix]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!mode) return;
    const timer = window.setTimeout(() => document.querySelector<HTMLElement>("[data-autofocus]")?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [mode]);

  useEffect(() => {
    if (!confirming) return;
    confirmRef.current?.querySelector<HTMLElement>("button")?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setConfirming(false);
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [confirming]);

  const accounts = list?.accounts ?? [];
  const canSave = name.trim().length > 0 && centsFromInput(amount) != null && /^\d{4}-\d{2}-\d{2}$/.test(date) && Boolean(accountId) && !saving;

  function openAdd() {
    setName("");
    setAmount("");
    setDate(forecast?.today || "");
    setRecurrence("biweekly");
    setAccountId(accounts[0]?.id || "");
    setError("");
    setEditing(null);
    setMode("add");
  }

  function openEdit(item: Income) {
    setName(item.name);
    setAmount((item.amountCents / 100).toFixed(2));
    setDate(item.nextDate);
    setRecurrence(item.recurrence);
    setAccountId(item.accountId);
    setError("");
    setEditing(item);
    setMode("edit");
  }

  function closeForm() {
    setMode("");
    setEditing(null);
    setError("");
    setConfirming(false);
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    const cents = centsFromInput(amount);
    if (!name.trim()) return setError("Name required.");
    if (cents == null) return setError("Enter a valid amount.");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return setError("Enter a valid date.");
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setError("");
    try {
      const response = await fetch(editing ? `/api/finance/income/${editing.id}${suffix}` : `/api/finance/income${suffix}`, {
        method: editing ? "PATCH" : "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: name.trim(), amountCents: cents, nextDate: date, recurrence, accountId }),
      });
      if (!response.ok) {
        const failure = (await response.json().catch(() => null)) as { detail?: string } | null;
        setError(failure?.detail || "Couldn’t save that income.");
        return;
      }
      closeForm();
      await load();
    } catch {
      setError("Couldn’t save that income.");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  async function remove() {
    if (!editing) return;
    try {
      const response = await fetch(`/api/finance/income/${editing.id}${suffix}`, { method: "DELETE" });
      if (!response.ok) throw new Error("delete");
    } catch {
      setConfirming(false);
      setError("Couldn’t delete that income.");
      return;
    }
    closeForm();
    await load();
  }

  const chip = (active: boolean) => `inline-flex min-h-11 items-center rounded-full border px-4 text-body font-medium ${active ? "border-ink bg-ink text-page" : "border-line text-muted"}`;
  const fieldClass = "h-[52px] w-full rounded-2xl border border-line bg-surface px-4 text-base text-ink outline-none focus:border-2 focus:border-ink";

  const form = (
    <div className="px-5 py-4">
      <form id="income-form" onSubmit={(event) => void save(event)}>
        <label className="mb-4 block">
          <span className="mb-1.5 block text-body">Name</span>
          <input value={name} onChange={(event) => { setName(event.target.value); setError(""); }} placeholder="Paycheck (example)" aria-label="Name" autoComplete="off" data-autofocus="true" className={fieldClass} />
        </label>
        <div className="mb-4 grid grid-cols-2 gap-3">
          <label className="min-w-0">
            <span className="mb-1.5 block text-body">Amount</span>
            <input value={amount} onChange={(event) => { setAmount(event.target.value); setError(""); }} placeholder="$0.00" aria-label="Amount" inputMode="decimal" className={fieldClass} />
          </label>
          <label className="min-w-0">
            <span className="mb-1.5 block text-body">Next date</span>
            <input type="date" value={date} onChange={(event) => setDate(event.target.value)} aria-label="Next date" className={fieldClass} />
          </label>
        </div>
        <p className="mb-2 text-body">Repeats</p>
        <div className="mb-4 flex flex-wrap gap-2">
          {REPEATS.map((item) => (
            <button key={item.id} type="button" aria-pressed={recurrence === item.id} onClick={() => setRecurrence(item.id)} className={chip(recurrence === item.id)}>
              {item.name}
            </button>
          ))}
        </div>
        <p className="mb-2 text-body">Lands in</p>
        <div className="flex flex-wrap gap-2">
          {accounts.map((account) => (
            <button key={account.id} type="button" aria-pressed={accountId === account.id} onClick={() => setAccountId(account.id)} className={chip(accountId === account.id)}>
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
      {mode === "edit" ? <DeleteRow onClick={() => setConfirming(true)} /> : null}
    </div>
  );

  let content;
  if (failed) content = <LoadError onRetry={() => void load()} />;
  else if (!forecast || !list) content = <Loading />;
  else if (mode) content = form;
  else content = <ForecastBody forecast={forecast} list={list} all={all} onAll={() => setAll(true)} onAdd={openAdd} onEdit={openEdit} />;

  const action = mode ? (
    <button type="submit" form="income-form" disabled={!canSave} className="inline-flex h-11 min-w-11 items-center justify-center bg-transparent p-0 disabled:opacity-50">
      <span className="inline-flex h-8 items-center justify-center rounded-xl bg-brand px-3.5 text-body font-medium text-on-brand">Save</span>
    </button>
  ) : null;

  return (
    <>
      <OverlayPanel
        wide={wide}
        depth={mode ? 1 : 0}
        title={mode === "edit" ? "Edit income" : mode === "add" ? "Add income" : "Next 30 days"}
        onClose={onClose}
        onBack={mode ? closeForm : undefined}
        form={Boolean(mode)}
        confirming={confirming}
        slim={Boolean(mode)}
        sheet={Boolean(mode)}
        action={action}
      >
        <div data-panel="forecast">{content}</div>
      </OverlayPanel>
      {confirming ? (
        <div ref={confirmRef}>
          <ConfirmDialog title="Delete this income?" onCancel={() => setConfirming(false)} onConfirm={() => void remove()} />
        </div>
      ) : null}
    </>
  );
}

function ForecastBody({ forecast, list, all, onAll, onAdd, onEdit }: { forecast: Forecast; list: IncomeList; all: boolean; onAll: () => void; onAdd: () => void; onEdit: (item: Income) => void }) {
  if (forecast.empty || forecast.endCents == null || forecast.startCents == null) {
    return (
      <div className="px-5 py-10 text-center" data-forecast="empty">
        <p className="text-body">No cash accounts to forecast from.</p>
        <p className="mt-1 text-meta text-muted">Add a checking or savings account on Accounts.</p>
      </div>
    );
  }

  const events = all ? forecast.events : forecast.events.slice(0, SHOWN);
  const lowest = forecast.lowest;
  return (
    <div className="px-5 py-5" data-forecast="ready" data-end={forecast.endCents} data-lowest={lowest ? lowest.balanceCents : ""}>
      <p className="text-meta text-muted">In {forecast.days} days · {day(forecast.end)}</p>
      <p className="mt-2 text-ui-40 font-normal leading-none tracking-tight tabular-nums text-ink" style={forecast.endCents < 0 ? ALERT : undefined} data-forecast-end>
        {money(forecast.endCents)}
      </p>
      <p className="mt-2 text-meta text-muted">
        From {money(forecast.startCents)} in cash today
        {forecast.asOf ? ` (balances as of ${asOfLabel(forecast.asOf)})` : ""}
      </p>
      {forecast.stale ? (
        <p className="mt-3 rounded-2xl border border-line px-3.5 py-3 text-meta text-muted" data-forecast-stale role="status">
          Not live: {forecast.staleAccounts.join(", ")} {forecast.staleAccounts.length === 1 ? "has" : "have"} an older balance, so this starts from the last one saved.
        </p>
      ) : null}

      {lowest ? (
        <div className="mt-6 flex items-baseline justify-between gap-3 border-t border-line pt-4" data-forecast-lowest>
          <span className="text-body text-ink">Lowest point</span>
          <span className="text-body font-medium tabular-nums" style={lowest.balanceCents < 0 ? ALERT : undefined}>
            {money(lowest.balanceCents)} <span className="font-normal text-muted">{lowest.date === forecast.today ? "today" : day(lowest.date)}</span>
          </span>
        </div>
      ) : null}

      <h3 className="mt-6 text-meta text-muted">Coming up</h3>
      {forecast.events.length ? (
        <ul className="mt-1 border-t border-line" data-forecast-events>
          {events.map((event, index) => (
            <li key={`${event.billId || event.incomeId || event.owedId}-${event.date}-${index}`} className="flex min-h-[56px] items-center justify-between gap-3 border-b border-line py-2" data-forecast-event={event.billId || event.incomeId || event.owedId} data-kind={event.kind}>
              <span className="min-w-0">
                <span className="block truncate text-body text-ink">{event.name}</span>
                <span className="block text-meta text-muted">{day(event.date)} · {event.kind === "income" ? "Income · " : event.kind === "owed" ? "Owed · " : ""}balance {money(event.balanceCents)}</span>
              </span>
              <span className="shrink-0 text-body font-medium tabular-nums text-ink">{money(event.amountCents, event.kind === "income")}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-body text-muted" data-forecast-none>
          No bills in the next {forecast.days} days.
        </p>
      )}
      {forecast.events.length > SHOWN && !all ? (
        <button type="button" className="mt-2 min-h-11 text-meta font-medium text-muted" onClick={onAll}>
          Show all {forecast.events.length}
        </button>
      ) : null}

      {forecast.unknowns.length ? (
        <div className="mt-6" data-forecast-unknowns>
          <h3 className="text-meta text-muted">Not counted</h3>
          <ul className="mt-1 border-t border-line">
            {forecast.unknowns.map((item) => (
              <li key={item.billId || item.incomeId || item.owedId} className="border-b border-line py-3" data-forecast-unknown={item.billId || item.incomeId || item.owedId}>
                <span className="block text-body text-ink">{item.name}</span>
                <span className="block text-meta text-muted">{item.detail}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="mt-6" data-forecast-income>
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-meta text-muted">Income</h3>
          <button type="button" aria-label="Add income" onClick={onAdd} className="min-h-11 px-2 text-body font-medium text-accent">
            Add
          </button>
        </div>
        {list.income.length ? (
          <ul className="border-t border-line">
            {list.income.map((item) => (
              <li key={item.id} className="border-b border-line">
                <button type="button" data-income-row={item.id} onClick={() => onEdit(item)} className="flex min-h-[56px] w-full items-center justify-between gap-3 py-2 text-left text-ink">
                  <span className="min-w-0">
                    <span className="block truncate text-body">{item.name}</span>
                    <span className="block truncate text-meta text-muted">
                      {REPEATS.find((entry) => entry.id === item.recurrence)?.name || item.recurrence} · next {day(item.upcoming)} · {item.accountName}
                    </span>
                  </span>
                  <span className="shrink-0 text-body font-medium tabular-nums">{money(item.amountCents, true)}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-body text-muted" data-income-none>
            No recurring income yet. Add a paycheck to count it here.
          </p>
        )}
      </div>

      <p className="mt-6 text-meta text-muted">Cash balances, recurring bills, and the recurring income you entered.</p>
    </div>
  );
}
