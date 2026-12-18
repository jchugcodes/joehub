"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { buyAnswer, priceFromInput, priceMax } from "../lib/can-buy.mjs";
import { runway } from "../lib/now.mjs";
import { Block, LoadError, TextLine } from "./Skeleton";
import { DeleteRow } from "./FieldGroup";
import { Icon } from "./Icon";
import { Legend } from "./Legend";
import { ConfirmDialog, OverlayPanel } from "./OverlayPanel";
import { Runway } from "./Runway";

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
type Point = { date: string; endCents: number; lowCents: number };
export type Forecast = {
  today: string;
  daily: { date: string; balanceCents: number }[];
  points: Point[];
  setAsideCents: number;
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
const SHOWN = 8;
const STEP_CENTS = 1_000;
const START_PRICE = 10_000;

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

function dayName(ymd: string) {
  const [year, month, date] = ymd.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(Date.UTC(year, month - 1, date));
}

/** Whole dollars, rounded toward less money (down when positive, more negative when below zero), so a figure never promises more than there is. */
function dollars(cents: number) {
  const whole = cents < 0 ? Math.ceil(Math.abs(cents) / 100) : Math.floor(cents / 100);
  return `${cents < 0 ? "−" : ""}$${whole.toLocaleString("en-US")}`;
}

/** A shortfall in whole dollars, rounded up so it is never understated. */
function shortDollars(cents: number) {
  return `$${Math.ceil(Math.max(0, cents) / 100).toLocaleString("en-US")}`;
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
 * FY "Can I buy it?": a price in, a date out. Drag the price (or type it) and the answer, the line and the low point
 * move together. The line is checking and wallet over 30 days of bills and paydays only; the answer keeps bills and
 * set-asides covered on every day (lib/can-buy.mjs). Below it: what is coming up, what is not counted, and the
 * recurring income Joe entered (FG-2). Add and edit income open as a second view in the same panel.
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
  const [price, setPrice] = useState(START_PRICE);
  const [priceText, setPriceText] = useState(String(START_PRICE / 100));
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
  else
    content = (
      <ForecastBody
        forecast={forecast}
        list={list}
        all={all}
        price={price}
        priceText={priceText}
        onPrice={(cents, text) => {
          setPrice(cents);
          setPriceText(text);
        }}
        onAll={() => setAll(true)}
        onAdd={openAdd}
        onEdit={openEdit}
      />
    );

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
        title={mode === "edit" ? "Edit income" : mode === "add" ? "Add income" : "Can I buy it?"}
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

function ForecastBody({
  forecast,
  list,
  all,
  price,
  priceText,
  onPrice,
  onAll,
  onAdd,
  onEdit,
}: {
  forecast: Forecast;
  list: IncomeList;
  all: boolean;
  price: number;
  priceText: string;
  onPrice: (cents: number, text: string) => void;
  onAll: () => void;
  onAdd: () => void;
  onEdit: (item: Income) => void;
}) {
  const top = useMemo(() => priceMax(forecast), [forecast]);
  const marks = useMemo(() => runway(forecast), [forecast]);
  if (forecast.empty || forecast.endCents == null || forecast.startCents == null || !forecast.points?.length || !marks) {
    return (
      <div className="px-5 py-10 text-center" data-forecast="empty">
        <p className="text-body">No checking or wallet account to forecast from.</p>
        <p className="mt-1 text-meta text-muted">Add one on Accounts.</p>
      </div>
    );
  }

  const answer = buyAnswer(forecast, price);
  const events = all ? forecast.events : forecast.events.slice(0, SHOWN);
  const aside = forecast.setAsideCents || 0;
  const title = answer.answer === "today" ? "Yes, today." : answer.answer === "wait" && answer.date ? `Wait until ${dayName(answer.date)}.` : "Not within 30 days.";
  const why =
    answer.answer === "today"
      ? `${dollars(answer.spareCents)} to spare at the low point`
      : answer.answer === "wait"
        ? `Today it would leave you ${shortDollars(answer.shortCents)} short`
        : "Bills and set-asides need the rest";
  const low = answer.low!;
  const line = { ...marks, points: answer.ends, low };
  const lowShort = low.cents < aside;
  return (
    <div className="px-5 py-5 font-outfit" data-forecast="ready" data-answer={answer.answer} data-buy-day={answer.day} data-price={answer.priceCents} data-lowest={low.cents} data-end={forecast.endCents}>
      <div aria-live="polite">
        <p className="text-[34px] font-semibold leading-10 tracking-[-0.035em]" data-buy-answer>
          {title}
        </p>
        <p className={`mt-1.5 ${answer.answer === "today" ? "text-muted" : "text-ink"}`} data-buy-why>
          {answer.answer === "today" ? null : <Icon name={answer.answer === "never" ? "alert" : "clock"} size={18} className="-mt-0.5 mr-1.5 inline-block align-middle" />}
          {why}
        </p>
      </div>

      <div className="mt-5 flex items-center justify-between gap-3">
        <label htmlFor="buy-price" className="font-medium">
          It costs
        </label>
        <span className="flex h-12 w-[150px] items-center rounded-ds-md bg-well px-3 focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ink">
          <span className="text-figure font-semibold text-muted" aria-hidden="true">
            <span className="ds-cur">$</span>
          </span>
          <input
            id="buy-price"
            value={priceText}
            inputMode="decimal"
            autoComplete="off"
            aria-label="Price"
            className="w-full min-w-0 bg-transparent text-right text-figure font-semibold tabular-nums outline-none focus-visible:outline-none"
            onChange={(event) => {
              const text = event.target.value;
              const cents = priceFromInput(text);
              onPrice(cents == null ? price : cents, text);
            }}
            data-price-input
          />
        </span>
      </div>
      <input
        type="range"
        className="ds-range mt-1"
        min={0}
        max={top}
        step={STEP_CENTS}
        value={Math.min(price, top)}
        aria-label="Drag the price"
        aria-valuetext={dollars(price)}
        onChange={(event) => {
          const cents = Number(event.target.value);
          onPrice(cents, String(cents / 100));
        }}
        style={{ "--c": "var(--brand)", "--p": Math.min(100, (price / top) * 100) } as CSSProperties}
        data-price-range
      />

      <div className="mt-3">
        <div className="font-medium">If you bought it today</div>
        <div className="mt-2">
          <Runway
            line={line}
            lows={answer.lows}
            base={forecast.points.map((point) => point.endCents)}
            floor={aside}
            label={`Cash for 30 days from checking and wallet, bills and paydays only, less ${dollars(price)} today. Lowest ${dollars(low.cents)} on ${dayName(low.date)}${aside ? `, with ${dollars(aside)} set aside` : ""}.`}
          />
        </div>
        <div className="mt-3">
          <Legend
            items={[
              { name: `low, ${low.date === forecast.today ? "today" : dayName(low.date)}`, value: dollars(low.cents), color: lowShort ? "var(--warn)" : "var(--ink)" },
              ...(aside ? [{ name: "set aside", value: dollars(aside), color: "var(--muted)", hatch: true }] : []),
            ]}
          />
        </div>
        {lowShort ? (
          <p className="mt-2 flex items-center gap-1.5 font-medium text-warn" data-buy-short>
            <Icon name="alert" size={18} />
            Short by {shortDollars(aside - low.cents)} at the low
          </p>
        ) : null}
      </div>

      {forecast.stale ? (
        <p className="mt-4 flex gap-2 rounded-card bg-well px-3.5 py-3 text-meta text-muted" data-forecast-stale role="status">
          <Icon name="status" size={18} className="shrink-0" />
          <span>
            Not live: {forecast.staleAccounts.join(", ")} {forecast.staleAccounts.length === 1 ? "has" : "have"} an older balance, so this starts from the last one saved
            {forecast.asOf ? ` (${asOfLabel(forecast.asOf)})` : ""}.
          </span>
        </p>
      ) : null}

      <h3 className="mb-1 mt-6 text-section font-semibold">Coming up</h3>
      {forecast.events.length ? (
        <ul data-forecast-events>
          {events.map((event, index) => (
            <li key={`${event.billId || event.incomeId || event.owedId}-${event.date}-${index}`} className="flex min-h-[52px] items-center gap-3 border-t border-line py-2 first:border-t-transparent" data-forecast-event={event.billId || event.incomeId || event.owedId} data-kind={event.kind}>
              <span className="w-[92px] shrink-0 whitespace-nowrap text-muted">{dayName(event.date)}</span>
              <span className="min-w-0 flex-1 truncate font-medium">{event.name}</span>
              <span className={`shrink-0 font-medium tabular-nums ${event.kind === "income" ? "text-gain" : ""}`}>{money(event.amountCents, event.kind === "income")}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted" data-forecast-none>
          No bills in the next {forecast.days} days.
        </p>
      )}
      {forecast.events.length > SHOWN && !all ? (
        <button type="button" className="ds-focus mt-1 min-h-11 font-medium text-accent" onClick={onAll}>
          Show all {forecast.events.length}
        </button>
      ) : null}

      {forecast.unknowns.length ? (
        <div className="mt-6" data-forecast-unknowns>
          <h3 className="mb-1 text-section font-semibold">Not counted</h3>
          <ul>
            {forecast.unknowns.map((item) => (
              <li key={item.billId || item.incomeId || item.owedId} className="border-t border-line py-2.5 first:border-t-transparent" data-forecast-unknown={item.billId || item.incomeId || item.owedId}>
                <span className="block font-medium">{item.name}</span>
                <span className="block text-meta text-muted">{item.detail}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="mt-6" data-forecast-income>
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-section font-semibold">Income</h3>
          <button type="button" aria-label="Add income" onClick={onAdd} className="ds-focus min-h-11 px-2 font-medium text-accent">
            Add
          </button>
        </div>
        {list.income.length ? (
          <ul>
            {list.income.map((item) => (
              <li key={item.id} className="border-t border-line first:border-t-transparent">
                <button type="button" data-income-row={item.id} onClick={() => onEdit(item)} className="ds-focus flex min-h-[56px] w-full items-center justify-between gap-3 py-2 text-left text-ink">
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{item.name}</span>
                    <span className="block truncate text-meta text-muted">
                      {REPEATS.find((entry) => entry.id === item.recurrence)?.name || item.recurrence} · next {day(item.upcoming)} · {item.accountName}
                    </span>
                  </span>
                  <span className="shrink-0 font-medium tabular-nums text-gain">{money(item.amountCents, true)}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted" data-income-none>
            No recurring income yet. Add a paycheck to count it here.
          </p>
        )}
      </div>

      <p className="mt-6 text-meta text-muted">Checking and wallet, bills and paydays only. No guessed spending.</p>
    </div>
  );
}
