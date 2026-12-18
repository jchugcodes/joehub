"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { goalStatus, money } from "../lib/finance.mjs";
import { goalDateShort, goalFigures, goalLine, goalPercent, goalsSummary, goalsView } from "../lib/goals-view.mjs";
import { focusReturnSelector, readOverlayHold } from "../lib/overlay-motion.mjs";
import { readSkeletonHold } from "../lib/skeleton-gate.mjs";
import { GoalsSkeleton, LoadError, RefreshBar, TextLine } from "./Skeleton";
import { useSkeletonPhase } from "./SkeletonHold";
import { useOverlayHolds, useSkeletonHolds, useSkeletons } from "./LivePages";
import { DeleteRow, FactRow, FieldGroup } from "./FieldGroup";
import { FinanceTabs } from "./FinanceTabs";
import { Icon } from "./Icon";
import { ConfirmDialog, OverlayPanel } from "./OverlayPanel";
import { Wordmark } from "./Brand";
import { goalsVerdict, screenToday } from "../lib/verdicts.mjs";

type Goal = {
  slug: string;
  name: string;
  value: number;
  amount: string;
  target: string;
  note: string;
  savedCents?: number;
  targetCents?: number;
  monthlyCents?: number | null;
  kind?: string;
  account?: string;
  color?: string;
  status?: string;
  period?: string;
  targetDate?: string;
};

type AddDraft = { name: string; kind: string; saved: string; target: string; note: string; account: string; monthly: string };

type EditDraft = {
  name: string;
  saved: string;
  target: string;
  status: string;
  period: string;
  targetDate: string;
  monthly: string;
};

const BLANK: AddDraft = { name: "", kind: "Savings", saved: "", target: "", note: "", account: "", monthly: "" };

function centsFromInput(value: string) {
  const cleaned = value.replace(/[$,\s]/g, "");
  if (!/^\d+(\.\d{0,2})?$/.test(cleaned)) return null;
  const [whole, frac = ""] = cleaned.split(".");
  return Number(whole) * 100 + Number(frac.padEnd(2, "0"));
}

function dollars(cents: number) {
  const whole = Math.floor(Math.abs(cents) / 100);
  const frac = Math.abs(cents) % 100;
  return frac === 0 ? String(whole) : `${whole}.${String(frac).padStart(2, "0")}`;
}

function wholeDollars(cents: number) {
  return `${cents < 0 ? "−" : ""}$${Math.trunc(Math.abs(cents) / 100).toLocaleString("en-US")}`;
}

function statusLabel(status: string) {
  if (status === "not_started") return "Not started";
  if (status === "paused") return "Paused";
  if (status === "inactive") return "Inactive";
  return "Active";
}

function editFrom(goal: Goal): EditDraft {
  return {
    name: goal.name,
    saved: Number.isInteger(goal.savedCents) ? dollars(goal.savedCents as number) : "",
    target: Number.isInteger(goal.targetCents) ? dollars(goal.targetCents as number) : "",
    status: goalStatus(goal),
    period: goal.period === "yearly" ? "yearly" : "none",
    targetDate: goal.targetDate || "",
    monthly: Number.isInteger(goal.monthlyCents) ? dollars(goal.monthlyCents as number) : "",
  };
}

/** The goal's ring, in ink: it lives in the panel only. */
function Ring({ value, label }: { value: number; label: string }) {
  const size = 120;
  const stroke = 8;
  const radius = size / 2 - stroke;
  const length = 2 * Math.PI * radius;
  const shown = Math.max(0, Math.min(100, Math.round(value)));
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }} data-ring={shown}>
      <svg width={size} height={size} className="-rotate-90" role="img" aria-label={label}>
        <circle cx={size / 2} cy={size / 2} r={radius} stroke="var(--line)" strokeWidth={stroke} fill="none" />
        <circle cx={size / 2} cy={size / 2} r={radius} stroke="var(--ink)" strokeWidth={stroke} fill="none" strokeLinecap="round" strokeDasharray={`${(shown / 100) * length} ${length}`} />
      </svg>
      <span className="absolute inset-0 grid place-items-center text-body font-medium tabular-nums text-ink">{shown}%</span>
    </div>
  );
}

export function FinanceGoals({ selectedSlug = "" }: { selectedSlug?: string }) {
  const router = useRouter();
  const search = useSearchParams();
  const asOf = search.get("asOf") || "";
  const skeletonOn = useSkeletons();
  const holdsOn = useSkeletonHolds();
  const hold = readSkeletonHold(search, holdsOn);
  const overlayHold = readOverlayHold(search, useOverlayHolds());
  const [goals, setGoals] = useState<Goal[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [reloading, setReloading] = useState(false);
  const seenRef = useRef(false);
  const skeletonRef = useRef(false);
  skeletonRef.current = skeletonOn;
  const pending = !goals && !failed && hold !== "refresh" && hold !== "empty" && hold !== "error" && hold !== "skel";
  const { phase, refreshing, restart } = useSkeletonPhase(skeletonOn, hold, pending, Boolean(goals) || hold === "refresh" || hold === "empty", failed && !goals);
  const bones = skeletonOn && (hold === "skel" || phase === "skeleton");
  const showError = skeletonOn && (hold === "error" || (failed && !goals && phase !== "skeleton"));
  const showEmptyHold = skeletonOn && hold === "empty";
  const showBar = skeletonOn && (reloading || refreshing);
  const [wide, setWide] = useState(false);
  const [tone, setTone] = useState("");
  const [notice, setNotice] = useState("");
  const [mode, setMode] = useState<"" | "add" | "edit">("");
  const [confirming, setConfirming] = useState(false);
  const [showHidden, setShowHidden] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [field, setField] = useState("");
  const [draft, setDraft] = useState<AddDraft>(BLANK);
  const [edit, setEdit] = useState<EditDraft | null>(null);
  const idem = useRef("");
  const savingRef = useRef(false);
  const blocked = tone === "offline";
  const panelOffline = overlayHold === "offline" || blocked;

  const query = new URLSearchParams();
  if (asOf) query.set("asOf", asOf);
  const suffix = query.toString() ? `?${query.toString()}` : "";
  const listHref = `/finance/goals${suffix}`;

  const load = useCallback(async () => {
    const bar = seenRef.current && skeletonRef.current;
    if (bar) setReloading(true);
    try {
      const response = await fetch(`/api/finance/goals${suffix}`, { cache: "no-store" });
      if (!response.ok) throw new Error("goals");
      const body = (await response.json()) as unknown;
      const list = Array.isArray(body) ? (body as Goal[]) : [];
      setGoals(list);
      setFailed(false);
      seenRef.current = true;
      return list;
    } finally {
      if (bar) setReloading(false);
    }
  }, [suffix]);

  const failLoad = useCallback(() => {
    if (typeof navigator !== "undefined" && !navigator.onLine) setTone("offline");
    setFailed(true);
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
    const media = window.matchMedia("(min-width: 1024px)");
    const apply = () => setWide(media.matches);
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, []);

  useEffect(() => {
    const onOffline = () => setTone("offline");
    const onOnline = () => {
      setTone("");
      void load().catch(() => {});
    };
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    if (typeof navigator !== "undefined" && navigator.onLine === false) setTone("offline");
    return () => {
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
    };
  }, [load]);

  useEffect(() => {
    if (selectedSlug) return;
    let back = "";
    try {
      back = sessionStorage.getItem("joehub.goals.return") || "";
      if (back) sessionStorage.removeItem("joehub.goals.return");
    } catch {
      return;
    }
    if (!back) return;
    const timer = window.setTimeout(() => {
      const selector = focusReturnSelector(back);
      const link = selector ? document.querySelector(selector) : null;
      if (link instanceof HTMLElement) link.focus();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [selectedSlug]);

  useEffect(() => {
    setMode((current) => (current === "edit" ? "" : current));
    setConfirming(false);
    setEdit(null);
  }, [selectedSlug]);

  useEffect(() => {
    if (!mode) return;
    const timer = window.setTimeout(() => document.querySelector<HTMLElement>("[data-autofocus]")?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [mode]);

  const rows = goals ?? [];
  const view = goalsView(rows);
  const verdict = goalsVerdict(rows, screenToday(asOf)) as { tone: "plain"; text: string } | null;
  const selected = rows.find((goal) => goal.slug === selectedSlug) || null;
  const empty = Boolean(goals) && rows.length === 0;
  const showList = Boolean(goals) && !empty && !bones && !showError && !showEmptyHold;

  function closeOverlay() {
    setMode("");
    setConfirming(false);
    if (!selectedSlug) return;
    try {
      sessionStorage.setItem("joehub.goals.return", selectedSlug);
    } catch {
      // The list still opens without restoring focus.
    }
    router.push(listHref);
  }

  function openAdd() {
    if (blocked) {
      setNotice("Can’t edit offline");
      return;
    }
    idem.current = crypto.randomUUID();
    setConfirming(false);
    setError("");
    setField("");
    setDraft(BLANK);
    setMode("add");
  }

  function changeDraft(partial: Partial<AddDraft>) {
    setDraft((current) => ({ ...current, ...partial }));
    setError("");
    setField("");
  }

  function openEdit() {
    if (!selected || panelOffline) return;
    setError("");
    setField("");
    setConfirming(false);
    setEdit(editFrom(selected));
    setMode("edit");
  }

  function closeForm() {
    setMode("");
    setConfirming(false);
    setError("");
    setField("");
  }

  function changeEdit(partial: Partial<EditDraft>) {
    setEdit((current) => (current ? { ...current, ...partial } : current));
    setError("");
    setField("");
  }

  async function saveAdd(event: React.FormEvent) {
    event.preventDefault();
    if (savingRef.current || panelOffline) return;
    const savedCents = centsFromInput(draft.saved);
    const targetCents = centsFromInput(draft.target);
    const monthlyCents = draft.monthly.trim() === "" ? null : centsFromInput(draft.monthly);
    if (savedCents == null) {
      setField("saved");
      setError("Enter an amount.");
      return;
    }
    if (targetCents == null || targetCents <= 0) {
      setField("target");
      setError("Enter a target.");
      return;
    }
    if (draft.monthly.trim() !== "" && monthlyCents == null) {
      setField("monthly");
      setError("Enter a monthly amount.");
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setError("");
    const response = await fetch("/api/finance/goals", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": idem.current },
      body: JSON.stringify({ name: draft.name, kind: draft.kind, savedCents, targetCents, monthlyCents, note: draft.note, account: draft.account }),
    }).catch(() => null);
    const body = response ? await response.json().catch(() => ({})) : {};
    savingRef.current = false;
    setSaving(false);
    if (!response || !response.ok) {
      setField(String(body.field || ""));
      setError(String(body.detail || "Could not save."));
      return;
    }
    closeForm();
    await load().catch(() => {});
    if (typeof body.slug === "string") router.push(`/finance/goals/${body.slug}${suffix}`);
  }

  async function saveEdit(event: React.FormEvent) {
    event.preventDefault();
    if (!selected || !edit || savingRef.current || panelOffline) return;
    const savedCents = centsFromInput(edit.saved);
    const targetCents = centsFromInput(edit.target);
    const monthlyCents = edit.monthly.trim() === "" ? null : centsFromInput(edit.monthly);
    if (savedCents == null || targetCents == null || targetCents <= 0) return;
    if (edit.monthly.trim() !== "" && monthlyCents == null) {
      setField("monthly");
      setError("Enter a monthly amount.");
      return;
    }
    const payload: Record<string, unknown> = {};
    if (edit.name.trim() !== selected.name) payload.name = edit.name.trim();
    if (savedCents !== selected.savedCents) payload.savedCents = savedCents;
    if (targetCents !== selected.targetCents) payload.targetCents = targetCents;
    if (edit.status !== goalStatus(selected)) payload.status = edit.status;
    if ((edit.period === "yearly" ? "yearly" : "none") !== (selected.period === "yearly" ? "yearly" : "none")) payload.period = edit.period;
    if (edit.targetDate !== (selected.targetDate || "")) payload.targetDate = edit.targetDate;
    const originalMonthly = Number.isInteger(selected.monthlyCents) ? selected.monthlyCents : null;
    if (monthlyCents !== originalMonthly) payload.monthlyCents = monthlyCents;
    if (!Object.keys(payload).length) return;
    savingRef.current = true;
    setSaving(true);
    setError("");
    const response = await fetch(`/api/finance/goals/${selected.slug}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    }).catch(() => null);
    const body = response ? await response.json().catch(() => ({})) : {};
    savingRef.current = false;
    setSaving(false);
    if (!response || !response.ok) {
      setField(String(body.field || ""));
      setError(String(body.detail || "Could not save."));
      return;
    }
    closeForm();
    await load().catch(() => {});
  }

  async function remove() {
    if (!selected || savingRef.current) return;
    if (panelOffline) {
      setNotice("Can’t edit offline");
      setConfirming(false);
      return;
    }
    savingRef.current = true;
    setSaving(true);
    const response = await fetch(`/api/finance/goals/${selected.slug}`, { method: "DELETE" }).catch(() => null);
    savingRef.current = false;
    setSaving(false);
    if (!response || !response.ok) {
      const body = response ? ((await response.json().catch(() => null)) as { detail?: string } | null) : null;
      setError(body?.detail || "Could not delete.");
      setConfirming(false);
      return;
    }
    setConfirming(false);
    closeForm();
    router.push(listHref);
    await load().catch(() => {});
  }

  const fieldClass = "mt-1 min-h-11 w-full min-w-0 rounded-xl border border-line bg-surface px-3 py-3 text-base outline-none focus:border-2 focus:border-ink";
  const moneyClass = "min-h-11 w-full min-w-0 rounded-xl border border-line bg-surface py-3 pl-7 pr-3 text-base outline-none focus:border-2 focus:border-ink";
  const errorLine = error ? (
    <p role="alert" className="text-meta font-medium text-warn" data-field={field}>
      {error}
    </p>
  ) : null;

  function moneyInput(id: string, value: string, onChange: (value: string) => void, hint: "next" | "done", autoFocus = false) {
    return (
      <div className="relative mt-1">
        <span aria-hidden="true" data-prefix="$" className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-base text-muted">$</span>
        <input id={id} inputMode="decimal" enterKeyHint={hint} value={value} onChange={(event) => onChange(event.target.value)} autoComplete="off" data-autofocus={autoFocus ? "true" : undefined} className={moneyClass} />
      </div>
    );
  }

  const addForm = (
    <form id="goal-add" onSubmit={(event) => void saveAdd(event)} className="space-y-4">
      <div>
        <label className="block text-meta font-medium" htmlFor="goal-name">Name</label>
        <input id="goal-name" data-autofocus="true" value={draft.name} onChange={(event) => changeDraft({ name: event.target.value })} enterKeyHint="next" autoComplete="off" className={fieldClass} />
      </div>
      <div>
        <label className="block text-meta font-medium" htmlFor="goal-kind">Type</label>
        <select id="goal-kind" value={draft.kind} onChange={(event) => changeDraft({ kind: event.target.value })} className={fieldClass}>
          <option>Savings</option>
          <option>Debt</option>
        </select>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="block text-meta font-medium" htmlFor="goal-saved">Saved</label>
          {moneyInput("goal-saved", draft.saved, (value) => changeDraft({ saved: value }), "next")}
        </div>
        <div>
          <label className="block text-meta font-medium" htmlFor="goal-target">Target</label>
          {moneyInput("goal-target", draft.target, (value) => changeDraft({ target: value }), "next")}
        </div>
      </div>
      <div>
        <label className="block text-meta font-medium" htmlFor="goal-monthly">Monthly</label>
        {moneyInput("goal-monthly", draft.monthly, (value) => changeDraft({ monthly: value }), "next")}
      </div>
      <div>
        <label className="block text-meta font-medium" htmlFor="goal-account">In account</label>
        <input id="goal-account" value={draft.account} onChange={(event) => changeDraft({ account: event.target.value })} enterKeyHint="next" autoComplete="off" className={fieldClass} />
      </div>
      <div>
        <label className="block text-meta font-medium" htmlFor="goal-note">Note</label>
        <input id="goal-note" value={draft.note} onChange={(event) => changeDraft({ note: event.target.value })} enterKeyHint="done" autoComplete="off" className={fieldClass} />
      </div>
      {errorLine}
    </form>
  );

  const editSaved = edit ? centsFromInput(edit.saved) : null;
  const editTarget = edit ? centsFromInput(edit.target) : null;
  const editMonthly = edit && edit.monthly.trim() !== "" ? centsFromInput(edit.monthly) : null;
  const editDirty = Boolean(
    selected &&
      edit &&
      (edit.name.trim() !== selected.name ||
        editSaved !== (selected.savedCents ?? null) ||
        editTarget !== (selected.targetCents ?? null) ||
        edit.status !== goalStatus(selected) ||
        (edit.period === "yearly" ? "yearly" : "none") !== (selected.period === "yearly" ? "yearly" : "none") ||
        edit.targetDate !== (selected.targetDate || "") ||
        editMonthly !== (Number.isInteger(selected.monthlyCents) ? selected.monthlyCents : null)),
  );
  const editValid = Boolean(edit && edit.name.trim() && editSaved != null && editTarget != null && editTarget > 0 && (edit.monthly.trim() === "" || editMonthly != null));
  const addTarget = centsFromInput(draft.target);
  const canSave = !saving && !panelOffline && (mode === "edit" ? editDirty && editValid : draft.name.trim().length > 0 && addTarget != null && addTarget > 0);

  // Saved comes first: adding to a goal is the edit Joe makes most.
  const editForm = edit ? (
    <form id="goal-edit" onSubmit={(event) => void saveEdit(event)} className="space-y-4">
      <div>
        <label className="block text-meta font-medium" htmlFor="goal-edit-saved">Saved</label>
        {moneyInput("goal-edit-saved", edit.saved, (value) => changeEdit({ saved: value }), "next", true)}
      </div>
      <div>
        <label className="block text-meta font-medium" htmlFor="goal-edit-target">Target</label>
        {moneyInput("goal-edit-target", edit.target, (value) => changeEdit({ target: value }), "next")}
      </div>
      <div>
        <label className="block text-meta font-medium" htmlFor="goal-edit-monthly">Monthly</label>
        {moneyInput("goal-edit-monthly", edit.monthly, (value) => changeEdit({ monthly: value }), "done")}
      </div>
      <div>
        <label className="block text-meta font-medium" htmlFor="goal-edit-name">Name</label>
        <input id="goal-edit-name" value={edit.name} onChange={(event) => changeEdit({ name: event.target.value })} enterKeyHint="next" autoComplete="off" className={fieldClass} />
      </div>
      <div>
        <label className="block text-meta font-medium" htmlFor="goal-edit-date">Target date</label>
        <input id="goal-edit-date" type="date" value={edit.targetDate} onChange={(event) => changeEdit({ targetDate: event.target.value })} className={fieldClass} />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="block text-meta font-medium" htmlFor="goal-edit-status">Status</label>
          <select id="goal-edit-status" value={edit.status} onChange={(event) => changeEdit({ status: event.target.value })} className={fieldClass}>
            <option value="active">Active</option>
            <option value="not_started">Not started</option>
            <option value="paused">Paused</option>
            <option value="inactive">Inactive</option>
          </select>
        </div>
        <div>
          <label className="block text-meta font-medium" htmlFor="goal-edit-period">Period</label>
          <select id="goal-edit-period" value={edit.period} onChange={(event) => changeEdit({ period: event.target.value })} className={fieldClass}>
            <option value="none">None</option>
            <option value="yearly">Yearly</option>
          </select>
        </div>
      </div>
      {errorLine}
    </form>
  ) : null;

  const offlineBanner = panelOffline ? (
    <p role="status" data-state="offline" className="mt-4 rounded-2xl bg-table-header px-4 py-3 text-left text-body text-ink dark:bg-white/10">
      You are offline.
    </p>
  ) : null;

  const selectedFigures = selected ? goalFigures(selected) : null;
  const selectedPercent = selected ? goalPercent(selected) : 0;
  const overlayBody =
    overlayHold === "error" ? (
      <LoadError onRetry={() => void load().catch(() => {})} />
    ) : overlayHold === "skel" ? (
      <div data-skeleton="goal" aria-busy="true" className="px-5 py-4">
        <TextLine height={24} width={150} />
        <TextLine height={12} width={180} className="mt-3" />
        <TextLine height={12} width={140} className="mt-3" />
      </div>
    ) : mode === "add" ? (
      <div className="px-5 py-4">{addForm}</div>
    ) : mode === "edit" ? (
      <div className="px-5 py-4">
        {editForm}
        <DeleteRow onClick={() => { if (!panelOffline) setConfirming(true); }} disabled={panelOffline} />
      </div>
    ) : selected && selectedFigures ? (
      <div className="px-5 py-4" data-goal-detail={selected.slug}>
        <div className="flex items-center gap-5">
          <Ring value={selectedPercent} label={`${selected.name} ${selectedPercent} percent`} />
          <div className="min-w-0">
            <p className="text-title font-medium tabular-nums text-ink">{selectedFigures.saved}</p>
            <p className="mt-1 text-body text-muted">
              of {selectedFigures.target}
              {selected.period === "yearly" ? <> <span data-yearly="true">yearly</span></> : null}
            </p>
          </div>
        </div>
        <FieldGroup label="facts" className="mt-5">
          <FactRow icon="income" label="Monthly" fact="monthly">
            {Number.isInteger(selected.monthlyCents) ? money(selected.monthlyCents as number) : "None"}
          </FactRow>
          <FactRow icon="calendar" label="Target date" fact="date">
            {goalDateShort(selected.targetDate) || "None"}
          </FactRow>
          <FactRow icon="status" label="Status" fact="status">
            {statusLabel(goalStatus(selected))}
          </FactRow>
          <FactRow icon="flag" label="Type" fact="type">
            {selected.kind || "Savings"}
          </FactRow>
          {selected.account ? (
            <FactRow icon="finance" label="In account" fact="account">
              <span className="truncate">{selected.account}</span>
            </FactRow>
          ) : null}
        </FieldGroup>
        {selected.note ? (
          <p className="mt-4 text-body text-muted" data-goal-note="">
            {selected.note}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="mt-4 text-meta font-medium text-warn">
            {error}
          </p>
        ) : null}
        {offlineBanner}
      </div>
    ) : goals ? (
      <p className="px-5 py-16 text-center text-body text-muted">That goal is not here.</p>
    ) : (
      <div data-skeleton="goal" aria-busy="true" className="px-5 py-4">
        <TextLine height={24} width={150} />
        <TextLine height={12} width={180} className="mt-3" />
      </div>
    );

  const panelAction = mode ? (
    <button type="submit" form={mode === "edit" ? "goal-edit" : "goal-add"} disabled={!canSave} className="inline-flex h-11 min-w-11 items-center justify-center bg-transparent p-0 disabled:opacity-50">
      <span className="inline-flex h-8 items-center justify-center rounded-xl bg-brand px-3.5 text-body font-medium text-on-brand">{saving ? "Saving…" : "Save"}</span>
    </button>
  ) : selected && !panelOffline ? (
    <button type="button" data-goal-action="edit" onClick={openEdit} className="inline-flex h-11 items-center px-2 text-body font-medium text-accent">
      Edit
    </button>
  ) : null;

  const panelOpen = Boolean(selectedSlug || mode);
  const panelTitle = mode === "add" ? "Add a goal" : mode === "edit" ? "Edit goal" : selected?.name || "Goal";

  function panel(panelWide: boolean) {
    return (
      <OverlayPanel
        wide={panelWide}
        depth={mode ? 1 : 0}
        title={panelTitle}
        onClose={selectedSlug && mode !== "add" ? closeOverlay : closeForm}
        onBack={mode === "edit" ? closeForm : undefined}
        form={Boolean(mode)}
        confirming={confirming}
        slim={Boolean(mode)}
        sheet={Boolean(mode)}
        action={panelAction}
      >
        {overlayBody}
      </OverlayPanel>
    );
  }

  // One kind of row: name and saved of target, a thin progress line, one muted line, chevron.
  function goalRow(goal: Goal, hidden: boolean) {
    const current = goal.slug === selectedSlug;
    const figures = goalFigures(goal);
    const percent = goalPercent(goal);
    return (
      <li key={goal.slug} className={`border-b border-line ${current ? "row-selected -mx-3 rounded-xl px-3" : ""}`}>
        <Link
          href={`/finance/goals/${goal.slug}${suffix}`}
          data-goal={goal.slug}
          aria-current={current ? "page" : undefined}
          className="flex min-h-[72px] min-w-0 items-center gap-3 py-3 text-ink hover:text-ink focus:text-ink"
        >
          <span className="min-w-0 flex-1">
            <span className="flex items-baseline justify-between gap-3">
              <span className={`min-w-0 truncate text-body ${hidden ? "text-muted" : "text-ink"}`}>{goal.name}</span>
              <span className="shrink-0 text-body font-medium tabular-nums">
                {figures.saved} <span className="font-normal text-muted">of {figures.target}</span>
              </span>
            </span>
            <span className="mt-2 block h-1 overflow-hidden rounded-full bg-line" aria-hidden="true">
              <span data-goal-bar={percent} className="block h-full rounded-full" style={{ width: `${percent}%`, background: hidden ? "var(--inactive)" : "var(--muted)" }} />
            </span>
            <span className="mt-1.5 block truncate text-meta text-muted" data-goal-line="">
              {goalLine(goal)}
            </span>
          </span>
          <Icon name="chevron" size={16} className="shrink-0 text-inactive" />
        </Link>
      </li>
    );
  }

  const monthly = view.monthlyCents;

  return (
    <main
      className="finance-type relative mx-auto w-full min-w-0 max-w-[1080px] text-ink"
      data-ready={showError ? "error" : goals && !(skeletonOn && phase === "skeleton" && hold !== "skel") ? "true" : undefined}
      data-goals={showError ? "error" : bones ? "skeleton" : empty ? "empty" : "list"}
      data-layout={wide ? "panel" : "sheet"}
    >
      <header className="relative flex items-center justify-between px-5 pt-2 lg:max-w-[600px]">
        {showBar ? <RefreshBar /> : null}
        <div>
          <p className="text-meta text-muted"><Wordmark /></p>
          <h1 className="text-title font-medium">Finance</h1>
        </div>
        <button type="button" aria-label="Add a goal" aria-disabled={blocked || undefined} onClick={openAdd} className={`min-h-11 min-w-11 px-2 text-body font-medium ${blocked ? "text-muted opacity-50" : "text-accent"}`}>
          Add
        </button>
      </header>
      <div className="mt-3">
        <FinanceTabs />
      </div>

      <div className={wide && panelOpen ? "flex min-w-0 items-start gap-6" : "min-w-0"}>
        <div className="min-w-0 flex-1 pb-10 lg:max-w-[600px]">
          {blocked ? (
            <p role="status" data-offline="true" className="mx-5 mt-3 rounded-2xl border border-line bg-surface px-3.5 py-3 text-body font-medium text-ink">
              Offline
            </p>
          ) : null}
          {notice ? (
            <p role="status" className="mx-5 mt-3 text-body">
              {notice}
            </p>
          ) : null}

          {showError ? <LoadError onRetry={retryLoad} /> : null}
          {showEmptyHold ? <p className="px-5 py-16 text-center text-body" data-state="empty">No goals.</p> : null}
          {bones && !showError && !showEmptyHold ? <GoalsSkeleton /> : null}
          {!goals && !skeletonOn && !failed ? <p className="px-5 py-8 text-body text-muted">Loading goals…</p> : null}
          {!goals && !skeletonOn && failed ? <LoadError onRetry={retryLoad} /> : null}
          {goals && !bones && !showError && !showEmptyHold && empty ? (
            <div className="reveal px-5 py-16 text-center" data-empty="true" data-state="empty">
              <p className="text-section font-medium">No goals yet</p>
              <p className="mx-auto mt-1 max-w-[320px] text-meta text-muted">Add one with a target. Give it a monthly amount and a date, and this screen says whether you’re on track.</p>
              <button type="button" onClick={openAdd} className="mx-auto mt-5 inline-flex min-h-12 min-w-[200px] items-center justify-center rounded-xl bg-brand px-4 text-body font-medium text-on-brand">
                Add a goal
              </button>
            </div>
          ) : null}
          {showList ? (
            <div className="reveal px-5" data-reveal="goals">
              <section className="pt-6" data-headline="goals" data-monthly={monthly ?? ""} data-saved={view.savedCents} data-target={view.targetCents} data-count={view.count}>
                {monthly != null ? (
                  <>
                    <p className="text-meta text-muted">Going to goals</p>
                    <p className="mt-2 leading-none tabular-nums text-ink">
                      <span className="text-ui-40 tracking-tight">{wholeDollars(monthly)}</span>
                      <span className="text-section text-muted">
                        {monthly % 100 ? `.${String(monthly % 100).padStart(2, "0")}` : ""} a month
                      </span>
                    </p>
                  </>
                ) : (
                  <>
                    <p className="text-meta text-muted">Saved toward goals</p>
                    <p className="mt-2 leading-none tabular-nums text-ink">
                      <span className="text-ui-40 tracking-tight">{wholeDollars(view.savedCents)}</span>
                      <span className="text-section text-muted">
                        {view.savedCents % 100 ? `.${String(view.savedCents % 100).padStart(2, "0")}` : ""} of {money(view.targetCents)}
                      </span>
                    </p>
                  </>
                )}
                <p className="mt-2 text-meta text-muted" data-summary="">
                  {goalsSummary(view)}
                </p>
                {verdict ? (
                  <p className="mt-1 text-meta text-muted" data-verdict={verdict.tone}>
                    {verdict.text}
                  </p>
                ) : null}
              </section>
              {view.active.length ? <ul className="mt-6 border-t border-line">{view.active.map((goal) => goalRow(goal, false))}</ul> : null}
              {view.hidden.length ? (
                showHidden ? (
                  <section className="mt-7" data-group="hidden">
                    <h2 className="flex items-baseline justify-between gap-3 text-meta text-muted">
                      <span>Hidden</span>
                      <span>Paused or inactive, not counted</span>
                    </h2>
                    <ul className="mt-1 border-t border-line">{view.hidden.map((goal) => goalRow(goal, true))}</ul>
                    <button type="button" data-hidden-toggle="true" aria-pressed="true" className="mt-1 inline-flex min-h-11 min-w-11 items-center text-meta text-muted" onClick={() => setShowHidden(false)}>
                      Hide
                    </button>
                  </section>
                ) : (
                  <button type="button" data-hidden-toggle="true" aria-pressed="false" className="mt-2 inline-flex min-h-11 min-w-11 items-center text-meta text-muted" onClick={() => setShowHidden(true)}>
                    Show {view.hidden.length} hidden
                  </button>
                )
              ) : null}
            </div>
          ) : null}
        </div>

        {wide && panelOpen ? panel(true) : null}
      </div>

      {!wide && panelOpen ? panel(false) : null}

      {confirming ? <ConfirmDialog title="Delete this goal?" detail={selected ? selected.name : undefined} onCancel={() => setConfirming(false)} onConfirm={() => void remove()} confirmDisabled={saving} /> : null}
    </main>
  );
}
