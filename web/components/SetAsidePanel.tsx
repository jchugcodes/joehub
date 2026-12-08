"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Block, LoadError, TextLine } from "./Skeleton";
import { DeleteRow } from "./FieldGroup";
import { ConfirmDialog, OverlayPanel } from "./OverlayPanel";

type SetAside = {
  id: string;
  name: string;
  perPaydayCents: number;
  incomeId: string;
  incomeName: string;
  incomeRemoved: boolean;
  startDate: string;
  usedCents: number;
  heldCents: number;
  nextPayday: string | null;
};
type Totals = { cashCents: number; setAsideCents: number; availableCents: number; noCash: boolean; stale: boolean; staleSince: string | null; staleAccounts: string[] };
type Snapshot = { today: string; setAsides: SetAside[]; incomes: { id: string; name: string; recurrence: string }[]; totals: Totals };
type Mode = "" | "add" | "edit" | "spend";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const ALERT = { color: "var(--chart-negative)" };

function day(ymd: string) {
  const [, month, date] = ymd.split("-").map(Number);
  return `${MONTHS[month - 1]} ${date}`;
}

function money(cents: number) {
  const abs = Math.abs(Math.round(cents));
  const text = abs % 100 ? (abs / 100).toFixed(2) : String(abs / 100);
  const [whole, frac] = text.split(".");
  return `${cents < 0 ? "−" : ""}$${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${frac ? `.${frac}` : ""}`;
}

function asOfLabel(iso: string) {
  return new Intl.DateTimeFormat("en-US", { timeZone: "America/Detroit", month: "short", day: "numeric" }).format(Date.parse(iso));
}

function centsFromInput(value: string) {
  const text = value.trim().replace(/[$,\s]/g, "");
  if (!/^\d+(\.\d{0,2})?$/.test(text)) return null;
  const [whole, frac = ""] = text.split(".");
  const cents = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  return Number.isSafeInteger(cents) && cents > 0 && cents <= 100_000_000 ? cents : null;
}

function Loading() {
  return (
    <div className="px-5 py-5" aria-busy="true" data-setaside="loading">
      <TextLine width="30%" />
      <Block width="55%" height={40} className="mt-3" />
      <TextLine width="60%" className="mt-3" />
      <div className="mt-8 space-y-4">
        <Block height={56} />
        <Block height={56} />
      </div>
    </div>
  );
}

/**
 * AC + SD: what is free to spend and what is set aside. The list shows each set-aside's held amount; Add, Edit and
 * Spent from it open as a second view in the same panel (like income in the forecast panel). Spending shows an Undo
 * line until the next change.
 */
export function SetAsidePanel({ wide, asOf, onClose }: { wide: boolean; asOf: string; onClose: () => void }) {
  const [data, setData] = useState<Snapshot | null>(null);
  const [failed, setFailed] = useState(false);
  const [mode, setMode] = useState<Mode>("");
  const [editing, setEditing] = useState<SetAside | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [amount, setAmount] = useState("");
  const [start, setStart] = useState("");
  const [incomeId, setIncomeId] = useState("");
  const [undo, setUndo] = useState<{ id: string; name: string; cents: number } | null>(null);
  const savingRef = useRef(false);
  const confirmRef = useRef<HTMLDivElement>(null);
  const suffix = asOf ? `?asOf=${encodeURIComponent(asOf)}` : "";

  const load = useCallback(async () => {
    setFailed(false);
    try {
      const response = await fetch(`/api/finance/set-asides${suffix}`, { cache: "no-store" });
      if (!response.ok) throw new Error("set-asides");
      setData((await response.json()) as Snapshot);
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

  const incomes = data?.incomes ?? [];
  const parsed = centsFromInput(amount);
  const canSave =
    !saving && parsed != null && (mode === "spend" || (name.trim().length > 0 && name.trim().length <= 60 && (mode === "edit" || (/^\d{4}-\d{2}-\d{2}$/.test(start) && Boolean(incomeId)))));

  function openAdd() {
    setName("");
    setAmount("");
    setStart(data?.today || "");
    setIncomeId(incomes[0]?.id || "");
    setError("");
    setEditing(null);
    setUndo(null);
    setMode("add");
  }

  function openEdit(item: SetAside) {
    setName(item.name);
    setAmount((item.perPaydayCents / 100).toFixed(2));
    setError("");
    setEditing(item);
    setUndo(null);
    setMode("edit");
  }

  function openSpend(item: SetAside) {
    setAmount("");
    setError("");
    setEditing(item);
    setUndo(null);
    setMode("spend");
  }

  function closeForm() {
    setMode("");
    setEditing(null);
    setError("");
    setConfirming(false);
  }

  async function send(path: string, method: string, body: unknown) {
    const response = await fetch(`${path}${suffix}`, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (!response.ok) {
      const failure = (await response.json().catch(() => null)) as { detail?: string } | null;
      return failure?.detail || "Couldn’t save that.";
    }
    return "";
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (parsed == null) return setError("Enter a valid amount.");
    if (mode !== "spend" && !name.trim()) return setError("Name required.");
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setError("");
    try {
      let problem = "";
      if (mode === "spend" && editing) problem = await send(`/api/finance/set-asides/${editing.id}`, "PATCH", { spendCents: parsed });
      else if (mode === "edit" && editing) problem = await send(`/api/finance/set-asides/${editing.id}`, "PATCH", { name: name.trim(), perPaydayCents: parsed });
      else problem = await send("/api/finance/set-asides", "POST", { name: name.trim(), perPaydayCents: parsed, incomeId, startDate: start });
      if (problem) {
        setError(problem);
        return;
      }
      if (mode === "spend" && editing) setUndo({ id: editing.id, name: editing.name, cents: parsed });
      closeForm();
      await load();
    } catch {
      setError("Couldn’t save that.");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  async function undoSpend() {
    if (!undo) return;
    const last = undo;
    setUndo(null);
    try {
      const problem = await send(`/api/finance/set-asides/${last.id}`, "PATCH", { spendCents: -last.cents });
      if (problem) setError(problem);
    } catch {
      setError("Couldn’t undo that.");
    }
    await load();
  }

  async function remove() {
    if (!editing) return;
    try {
      const response = await fetch(`/api/finance/set-asides/${editing.id}${suffix}`, { method: "DELETE" });
      if (!response.ok) throw new Error("delete");
    } catch {
      setConfirming(false);
      setError("Couldn’t delete that.");
      return;
    }
    closeForm();
    await load();
  }

  const fieldClass = "h-[52px] w-full rounded-2xl border border-line bg-surface px-4 text-base text-ink outline-none focus:border-2 focus:border-ink";
  const chip = (active: boolean) => `inline-flex min-h-11 items-center rounded-full border px-4 text-body font-medium ${active ? "border-ink bg-ink text-page" : "border-line text-muted"}`;

  const form = (
    <div className="px-5 py-4">
      <form id="setaside-form" onSubmit={(event) => void save(event)}>
        {mode === "spend" && editing ? (
          <>
            <p className="mb-4 text-meta text-muted">
              {editing.name} holds {money(editing.heldCents)}.
            </p>
            <label className="mb-4 block">
              <span className="mb-1.5 block text-body">Amount spent</span>
              <input value={amount} onChange={(event) => { setAmount(event.target.value); setError(""); }} placeholder="$0.00" aria-label="Amount spent" inputMode="decimal" autoComplete="off" data-autofocus="true" className={fieldClass} />
            </label>
          </>
        ) : (
          <>
            <label className="mb-4 block">
              <span className="mb-1.5 block text-body">Name</span>
              <input value={name} onChange={(event) => { setName(event.target.value); setError(""); }} placeholder="Trip (example)" aria-label="Name" autoComplete="off" maxLength={60} data-autofocus="true" className={fieldClass} />
            </label>
            <label className="mb-4 block">
              <span className="mb-1.5 block text-body">Amount per payday</span>
              <input value={amount} onChange={(event) => { setAmount(event.target.value); setError(""); }} placeholder="$0.00" aria-label="Amount per payday" inputMode="decimal" className={fieldClass} />
            </label>
            {mode === "add" ? (
              <>
                <label className="mb-4 block">
                  <span className="mb-1.5 block text-body">Start date</span>
                  <input type="date" value={start} onChange={(event) => setStart(event.target.value)} aria-label="Start date" className={fieldClass} />
                </label>
                <p className="mb-2 text-body">Follows</p>
                <div className="flex flex-wrap gap-2">
                  {incomes.map((item) => (
                    <button key={item.id} type="button" aria-pressed={incomeId === item.id} onClick={() => setIncomeId(item.id)} className={chip(incomeId === item.id)}>
                      {item.name}
                    </button>
                  ))}
                </div>
              </>
            ) : editing ? (
              <p className="text-meta text-muted">
                {editing.incomeRemoved ? "Income removed, so it no longer grows." : `Follows ${editing.incomeName}.`} Started {day(editing.startDate)}. A new amount counts from today; what it holds now stays.
              </p>
            ) : null}
          </>
        )}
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
  else if (!data) content = <Loading />;
  else if (mode) content = form;
  else content = <Body data={data} undo={undo} error={error} onAdd={openAdd} onEdit={openEdit} onSpend={openSpend} onUndo={() => void undoSpend()} />;

  const action = mode ? (
    <button type="submit" form="setaside-form" disabled={!canSave} className="inline-flex h-11 min-w-11 items-center justify-center bg-transparent p-0 disabled:opacity-50">
      <span className="inline-flex h-8 items-center justify-center rounded-xl bg-brand px-3.5 text-body font-medium text-on-brand">Save</span>
    </button>
  ) : null;

  return (
    <>
      <OverlayPanel
        wide={wide}
        depth={mode ? 1 : 0}
        title={mode === "edit" ? "Edit set-aside" : mode === "add" ? "Add set-aside" : mode === "spend" ? "Spent from it" : "Set aside"}
        onClose={onClose}
        onBack={mode ? closeForm : undefined}
        form={Boolean(mode)}
        confirming={confirming}
        slim={Boolean(mode)}
        sheet={Boolean(mode)}
        action={action}
      >
        <div data-panel="setaside">{content}</div>
      </OverlayPanel>
      {confirming ? (
        <div ref={confirmRef}>
          <ConfirmDialog title="Delete this set-aside?" onCancel={() => setConfirming(false)} onConfirm={() => void remove()} />
        </div>
      ) : null}
    </>
  );
}

function Body({ data, undo, error, onAdd, onEdit, onSpend, onUndo }: { data: Snapshot; undo: { name: string; cents: number } | null; error: string; onAdd: () => void; onEdit: (item: SetAside) => void; onSpend: (item: SetAside) => void; onUndo: () => void }) {
  const { totals, setAsides, incomes } = data;
  return (
    <div className="px-5 py-5" data-setaside="ready" data-available={totals.availableCents} data-set-aside={totals.setAsideCents} data-stale={totals.stale ? "true" : "false"}>
      <p className="text-meta text-muted">Available to spend</p>
      <p className="mt-2 text-ui-40 font-normal leading-none tracking-tight tabular-nums text-ink" style={totals.availableCents < 0 ? ALERT : undefined} data-setaside-available>
        {money(totals.availableCents)}
      </p>
      <p className="mt-2 text-meta text-muted" data-setaside-total>
        {money(totals.cashCents)} in cash − {money(totals.setAsideCents)} set aside
      </p>
      {totals.stale ? (
        <p className="mt-3 rounded-2xl border border-line px-3.5 py-3 text-meta text-muted" data-setaside-stale role="status">
          Not live{totals.staleSince ? `, as of ${asOfLabel(totals.staleSince)}` : ""}: {totals.staleAccounts.join(", ")} {totals.staleAccounts.length === 1 ? "has" : "have"} an older balance, so cash is the last one saved.
        </p>
      ) : null}
      {totals.availableCents < 0 ? (
        <p className="mt-3 text-meta text-muted" data-setaside-negative>
          More is set aside than there is in cash.
        </p>
      ) : null}

      {undo ? (
        <div className="mt-4 flex items-center justify-between gap-3 rounded-2xl border border-line px-3.5 py-1" data-setaside-undo role="status">
          <span className="min-w-0 truncate text-meta text-muted">
            Spent {money(undo.cents)} from {undo.name}
          </span>
          <button type="button" onClick={onUndo} className="min-h-11 shrink-0 px-2 text-body font-medium text-accent">
            Undo
          </button>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="mt-3 text-body text-warn">
          {error}
        </p>
      ) : null}

      <div className="mt-6 flex items-center justify-between gap-3">
        <h3 className="text-meta text-muted">Set-asides</h3>
        {incomes.length ? (
          <button type="button" aria-label="Add set-aside" onClick={onAdd} className="min-h-11 px-2 text-body font-medium text-accent">
            Add
          </button>
        ) : null}
      </div>
      {setAsides.length ? (
        <ul className="border-t border-line">
          {setAsides.map((item) => (
            <li key={item.id} className="border-b border-line" data-setaside-row={item.id}>
              <button type="button" data-setaside-edit={item.id} onClick={() => onEdit(item)} className="flex min-h-[56px] w-full items-center justify-between gap-3 pt-2 text-left text-ink">
                <span className="min-w-0">
                  <span className="block truncate text-body">{item.name}</span>
                  <span className="block truncate text-meta text-muted">
                    {money(item.perPaydayCents)} each payday ·{" "}
                    {item.incomeRemoved ? "Income removed" : item.startDate > data.today ?`starts ${day(item.startDate)}` : item.nextPayday ? `next ${day(item.nextPayday)}` : item.incomeName}
                  </span>
                </span>
                <span className="shrink-0 text-body font-medium tabular-nums" data-setaside-held={item.heldCents}>
                  {money(item.heldCents)}
                </span>
              </button>
              <button type="button" data-setaside-spend={item.id} onClick={() => onSpend(item)} className="min-h-11 pb-1 text-meta font-medium text-muted">
                Spent from it
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-body text-muted" data-setaside-none>
          {incomes.length ? "Nothing set aside yet. Add one to hold a little each payday." : "Add a paycheck under Next 30 days first, then set aside from it."}
        </p>
      )}

      <p className="mt-6 text-meta text-muted">Cash is your checking and savings. Each set-aside holds its amount on every payday of the income it follows.</p>
    </div>
  );
}
