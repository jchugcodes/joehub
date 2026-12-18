"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { capsPath } from "../lib/spending-href.mjs";
import { draftBudgets, fillPct, planTotals } from "../lib/plan.mjs";
import { Wordmark } from "./Brand";
import { FinanceTabs } from "./FinanceTabs";
import { HeroCard } from "./HeroCard";
import { Icon } from "./Icon";
import { Legend } from "./Legend";
import { ListRow } from "./ListRow";
import { Money } from "./Money";
import { Notice } from "./Notice";
import { ProgressBar } from "./ProgressBar";
import { Ring } from "./Ring";
import { Segmented } from "./Segmented";
import { SettingsLink } from "./SettingsLink";
import { Block } from "./Skeleton";
import { StackBar } from "./StackBar";
import { Ticks } from "./Ticks";

type Bucket = {
  slug: string;
  name: string;
  icon: string;
  color: string;
  budgetCents: number;
  spentCents: number;
  weekCapCents: number | null;
  weekSpentCents: number;
  avgCents: number | null;
};
type BillRow = { id: string; name: string; amountCents: number; count: number; totalCents: number; date: string; paid: boolean; overdue?: boolean; toggle: "paid" | "undo" | null };
type Goal = { slug: string; name: string; monthlyCents: number; pct: number; color: string };
type Recent = { id: string; payee: string; amountCents: number; date: string; type: string; category: string | null; bucket: string };
type Plan = {
  today: string;
  saved: boolean;
  month: { start: string; end: string; label: string; daysLeft: number };
  week: { start: string; end: string; daysLeft: number | null };
  incomeCents: number;
  billsCents: number;
  goalsCents: number;
  flexCents: number;
  spentCents: number;
  leftCents: number;
  openCents: number;
  over: boolean;
  buckets: Bucket[];
  uncategorized: { spentCents: number; avgCents: number | null };
  averageMonths: number;
  weekly: { count: number; capCents: number; spentCents: number; leftCents: number; over: boolean };
  bills: { rows: BillRow[]; totalCents: number; paidCount: number };
  goals: Goal[];
  recent: Recent[];
};
type Period = "Month" | "Week";

const PERIODS = ["Month", "Week"] as const;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const STEP_CENTS = 500;

/** Whole dollars, no sign. */
function whole(cents: number) {
  return Math.round(Math.abs(cents) / 100);
}

function dollars(cents: number) {
  return `${cents < 0 ? "−" : ""}$${whole(cents).toLocaleString("en-US")}`;
}

function shortDay(ymd: string) {
  return `${MONTHS[Number(ymd.slice(5, 7)) - 1]} ${Number(ymd.slice(8))}`;
}

function days(count: number) {
  return count === 1 ? "1 day" : `${count} days`;
}

/** A slider's top: twice the bigger of the value and the average, at least $500, rounded up to $50. */
function sliderMax(...values: (number | null)[]) {
  const top = Math.max(50_000, ...values.map((value) => (Number.isInteger(value) ? 2 * (value as number) : 0)));
  return Math.ceil(top / 5_000) * 5_000;
}

/**
 * FW Finance Plan: where does every dollar go? Left to spend, then the flexible buckets, bills and goals; Week shows
 * the caps. The pencil opens Edit plan, one sheet for every budget and goal amount. One request feeds the screen
 * (/api/finance/plan); the math is in lib/plan.mjs. Nothing polls: the screen reads again after a save or a paid tap.
 */
export function FinancePlan() {
  const router = useRouter();
  const search = useSearchParams();
  const asOf = search.get("asOf") || "";
  const editing = search.get("edit") === "plan";
  const [period, setPeriod] = useState<Period>(search.get("period") === "week" ? "Week" : "Month");
  const [data, setData] = useState<Plan | null>(null);
  const [failed, setFailed] = useState(false);
  const [wide, setWide] = useState(false);
  const [billBusy, setBillBusy] = useState("");
  const [billError, setBillError] = useState("");
  const asOfRef = useRef(asOf);
  asOfRef.current = asOf;

  const load = useCallback(async () => {
    const params = new URLSearchParams();
    if (asOfRef.current) params.set("asOf", asOfRef.current);
    try {
      const response = await fetch(`/api/finance/plan${params.size ? `?${params.toString()}` : ""}`, { cache: "no-store" });
      if (!response.ok) throw new Error(String(response.status));
      const body = (await response.json()) as Plan;
      if (!body || !Array.isArray(body.buckets)) throw new Error("no plan");
      setFailed(false);
      setData(body);
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const media = window.matchMedia("(min-width: 1024px)");
    const apply = () => setWide(media.matches);
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, []);

  const withClock = (path: string) => (asOf ? `${path}${path.includes("?") ? "&" : "?"}asOf=${encodeURIComponent(asOf)}` : path);

  function setEdit(open: boolean) {
    const params = new URLSearchParams(window.location.search);
    if (open) params.set("edit", "plan");
    else params.delete("edit");
    const query = params.toString();
    // A shallow history entry, so the iPhone back swipe closes the sheet.
    window.history.pushState(null, "", query ? `/finance/plan?${query}` : "/finance/plan");
  }

  async function toggleBill(row: BillRow) {
    if (!row.toggle || billBusy) return;
    setBillBusy(row.id);
    setBillError("");
    try {
      const response = await fetch(withClock(`/api/finance/bills/${encodeURIComponent(row.id)}`), {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ paid: row.toggle === "paid" }),
      });
      if (!response.ok) throw new Error(String(response.status));
      await load();
    } catch {
      setBillError(`${row.name} didn’t change. Try again.`);
    } finally {
      setBillBusy("");
    }
  }

  const week = period === "Week";
  const showError = !data && failed;

  return (
    <main className="finance-type relative mx-auto w-full max-w-[1080px] font-outfit text-ink" data-ready={data ? "true" : showError ? "error" : "false"} data-plan={showError ? "error" : !data ? "loading" : data.saved ? "saved" : "draft"}>
      <header className="flex items-center justify-between px-5 pb-1 pt-2 lg:max-w-[600px]">
        <p className="text-meta text-muted">
          <Wordmark />
        </p>
        <SettingsLink />
      </header>
      <h1 className="sr-only">Finance plan</h1>
      <FinanceTabs />
      {!data && !failed ? <PlanSkeleton /> : null}
      {showError ? (
        <div className="reveal px-5 pb-10 lg:max-w-[600px]" data-state="error">
          <Notice tone="warn" icon="alert" title="Plan didn’t load" body="Your data is safe. Try again in a moment." action="Retry" onAction={() => { setFailed(false); void load(); }} />
        </div>
      ) : null}
      {data ? (
        <div className={wide ? "flex min-w-0 items-start gap-6 pr-5" : ""}>
          <div className="reveal min-w-0 flex-1 space-y-3 px-5 pb-10 lg:max-w-[600px] lg:pr-0" data-reveal="plan">
            {week ? <WeekHero plan={data} onEdit={() => setEdit(true)} /> : <MonthHero plan={data} onEdit={() => setEdit(true)} />}
            <Segmented label="Period" options={PERIODS} value={period} onChange={setPeriod} />
            <Flexible plan={data} week={week} capsHref={withClock(capsPath({}))} bucketsHref={withClock("/finance/spending")} onOpen={(slug) => router.push(withClock(`/finance/spending?${week ? "period=week&" : ""}cat=${encodeURIComponent(slug)}`))} />
            {!week ? (
              <>
                <Bills plan={data} href={withClock("/finance/bills")} busy={billBusy} error={billError} onToggle={toggleBill} />
                <Goals goals={data.goals} href={withClock("/finance/goals")} />
              </>
            ) : null}
          </div>
          {wide ? <Latest plan={data} href={withClock("/finance/transactions")} /> : null}
        </div>
      ) : null}
      {data && editing ? (
        <EditPlan
          plan={data}
          setup={!data.saved}
          onClose={() => setEdit(false)}
          onBills={() => router.push(withClock("/finance/bills"))}
          onSaved={async () => {
            setEdit(false);
            await load();
          }}
        />
      ) : null}
    </main>
  );
}

function Sec({ title, right, id }: { title: string; right?: React.ReactNode; id: string }) {
  return (
    <div className="mb-1 mt-2 flex min-h-tap items-center justify-between">
      <h2 id={id} className="text-section font-semibold">
        {title}
      </h2>
      {right}
    </div>
  );
}

function More({ href, label, children }: { href: string; label: string; children: React.ReactNode }) {
  return (
    <Link href={href} aria-label={label} className="ds-focus -mr-2 inline-flex min-h-tap items-center gap-0.5 px-2 font-medium text-accent">
      {children}
      <Icon name="chevron" size={18} />
    </Link>
  );
}

function MonthHero({ plan, onEdit }: { plan: Plan; onEdit: () => void }) {
  const notch = (
    <>
      <b>{days(plan.month.daysLeft)}</b> left
    </>
  );
  if (!plan.saved) {
    return (
      <div data-hero="start">
        <HeroCard notch={<b>Start here</b>} label="Spent this month" value={<Money value={whole(plan.spentCents)} />} caption="Your first plan is drafted" action={{ label: "Edit plan", icon: "pencil", onClick: onEdit }}>
          <Ticks count={40} label={`${dollars(plan.spentCents)} spent this month, no plan yet`} parts={[{ value: 1, color: "var(--hero-low)" }]} />
          <button type="button" onClick={onEdit} className="ds-focus mt-5 inline-flex min-h-tap items-center gap-2 rounded-pill bg-on-hero px-5 font-semibold text-hero" data-start-plan="true">
            <Icon name="pencil" size={20} />
            Start your plan
          </button>
        </HeroCard>
      </div>
    );
  }
  const left = plan.leftCents;
  const open = plan.openCents;
  const caption = plan.over ? (
    <span className="inline-flex items-center gap-1.5" data-over="true">
      <Icon name="alert" size={18} />
      <b>{dollars(-left)} over</b> the plan
    </span>
  ) : plan.incomeCents > 0 ? (
    <>
      <b>{dollars(plan.incomeCents)}</b> in this month
    </>
  ) : (
    "No income set"
  );
  const parts = [
    { name: "Bills", value: plan.billsCents, color: "var(--hero-low)" },
    { name: "Goals", value: plan.goalsCents, color: "var(--hero-muted)" },
    { name: "Spent", value: plan.spentCents, color: "var(--hero-mid)" },
    { name: "Left", value: Math.max(0, left), color: "var(--brand)" },
    { name: "Open", value: Math.max(0, open), color: "var(--hero-muted)", hatch: true },
  ];
  return (
    <div data-hero="left" data-left-cents={left} data-open-cents={open}>
      <HeroCard notch={notch} label="Left to spend" value={<Money value={left < 0 ? -whole(left) : Math.floor(left / 100)} />} caption={caption} action={{ label: "Edit plan", icon: "pencil", onClick: onEdit }}>
        <StackBar
          label={`Income split: bills ${dollars(plan.billsCents)}, goals ${dollars(plan.goalsCents)}, spent ${dollars(plan.spentCents)}, left ${dollars(Math.max(0, left))}, ${open < 0 ? `over income ${dollars(-open)}` : `not planned ${dollars(open)}`}`}
          parts={parts}
        />
        <Legend
          items={[
            { name: "Bills", value: dollars(plan.billsCents), color: "var(--hero-low)" },
            { name: "Goals", value: dollars(plan.goalsCents), color: "var(--hero-muted)" },
            { name: "Spent", value: dollars(plan.spentCents), color: "var(--hero-mid)" },
            open < 0
              ? { name: "Over income", value: dollars(-open), color: "var(--warn)" }
              : { name: "Open", value: dollars(open), color: "var(--hero-muted)", hatch: true },
          ]}
        />
      </HeroCard>
    </div>
  );
}

function WeekHero({ plan, onEdit }: { plan: Plan; onEdit: () => void }) {
  const weekly = plan.weekly;
  const notch = plan.week.daysLeft != null ? (
    <>
      <b>{days(plan.week.daysLeft)}</b> left
    </>
  ) : (
    <b>This week</b>
  );
  const caption = !weekly.count ? (
    "No weekly caps yet"
  ) : weekly.over ? (
    <span className="inline-flex items-center gap-1.5" data-over="true">
      <Icon name="alert" size={18} />
      <b>{dollars(-weekly.leftCents)} over</b> {dollars(weekly.capCents)} in caps
    </span>
  ) : (
    <>of {dollars(weekly.capCents)} in weekly caps</>
  );
  return (
    <div data-hero="week" data-left-cents={weekly.leftCents}>
      <HeroCard notch={notch} label="Left this week" value={<Money value={weekly.leftCents < 0 ? -whole(weekly.leftCents) : Math.floor(weekly.leftCents / 100)} />} caption={caption} action={{ label: "Edit plan", icon: "pencil", onClick: onEdit }}>
        <Ticks
          count={40}
          label={`${dollars(weekly.spentCents)} of ${dollars(weekly.capCents)} spent this week`}
          parts={[
            { value: weekly.spentCents, color: weekly.over ? "var(--warn)" : "var(--hero-mid)" },
            { value: Math.max(0, weekly.leftCents), color: "var(--brand)" },
          ]}
        />
      </HeroCard>
    </div>
  );
}

function Flexible({ plan, week, capsHref, bucketsHref, onOpen }: { plan: Plan; week: boolean; capsHref: string; bucketsHref: string; onOpen: (slug: string) => void }) {
  const rows = week
    ? plan.buckets.filter((bucket) => bucket.weekCapCents)
    : plan.buckets.filter((bucket) => (plan.saved && bucket.budgetCents > 0) || bucket.spentCents !== 0);
  return (
    <section aria-labelledby="flex-title" data-flexible={rows.length}>
      <Sec
        id="flex-title"
        title={week ? "Weekly caps" : "Flexible"}
        right={week ? <More href={capsHref} label="Change weekly caps">Caps</More> : <More href={bucketsHref} label="Open buckets">Buckets</More>}
      />
      {rows.length || (!week && plan.uncategorized.spentCents) ? (
        <div className="rounded-card bg-surface px-4 py-1 shadow-raised">
          {rows.map((bucket) => {
            const of = week ? (bucket.weekCapCents as number) : plan.saved ? bucket.budgetCents : 0;
            const spent = week ? bucket.weekSpentCents : bucket.spentCents;
            const left = of - spent;
            const planned = of > 0;
            const over = planned && left < 0;
            return (
              <div key={bucket.slug} data-bucket={bucket.slug} data-over={over ? "true" : "false"}>
                <ListRow
                  icon={over ? "alert" : bucket.icon}
                  color={over ? "var(--warn)" : bucket.color}
                  title={bucket.name}
                  value={planned ? (over ? `${dollars(-left)} over` : `${dollars(left)} left`) : `${dollars(spent)} spent`}
                  valueClass={over ? "warn" : undefined}
                  onClick={() => onOpen(bucket.slug)}
                >
                  {planned ? <ProgressBar pct={fillPct(spent, of)} color={over ? "var(--warn)" : bucket.color} label={`${dollars(spent)} of ${dollars(of)}`} /> : null}
                </ListRow>
              </div>
            );
          })}
          {!week && plan.uncategorized.spentCents ? (
            <div data-bucket="uncategorized">
              <ListRow icon="list" ask color="var(--data-slate)" title="No bucket" value={`${dollars(plan.uncategorized.spentCents)} spent`} />
            </div>
          ) : null}
        </div>
      ) : (
        <p className="text-muted-strong">{week ? "No weekly caps yet." : "Nothing spent yet this month."}</p>
      )}
    </section>
  );
}

function Bills({ plan, href, busy, error, onToggle }: { plan: Plan; href: string; busy: string; error: string; onToggle: (row: BillRow) => void }) {
  const rows = plan.bills.rows;
  return (
    <section aria-labelledby="bills-title" data-bills={rows.length}>
      <Sec
        id="bills-title"
        title="Bills"
        right={
          <span className="flex items-center gap-2">
            {rows.length ? <span className="text-muted-strong" data-paid-count={plan.bills.paidCount}>{plan.bills.paidCount} of {rows.length} paid</span> : null}
            <More href={href} label="Open bills">
              <span className="sr-only">All bills</span>
            </More>
          </span>
        }
      />
      {error ? (
        <p className="mb-2 text-warn" role="alert">
          {error}
        </p>
      ) : null}
      {rows.length ? (
        <div className="rounded-card bg-surface px-4 py-1 shadow-raised">
          {rows.map((row) => {
            const label = row.toggle === "paid" ? `Mark ${row.name} paid` : row.toggle === "undo" ? `Mark ${row.name} not paid` : `${row.name}, ${row.paid ? "paid" : row.overdue ? "overdue since" : "due"} ${shortDay(row.date)}`;
            return (
              <div key={row.id} className="flex min-h-row items-center gap-3 border-t border-line py-2 first:border-t-transparent" data-bill={row.id} data-paid={row.paid ? "true" : "false"}>
                {row.toggle ? (
                  <button type="button" className="ds-focus -m-2 grid h-11 w-11 shrink-0 place-items-center rounded-ds-sm disabled:opacity-50" aria-label={label} aria-pressed={row.paid} disabled={Boolean(busy)} onClick={() => onToggle(row)} data-toggle={row.toggle}>
                    <span className="ds-check" data-on={row.paid ? "true" : "false"}>
                      <Icon name="check" size={16} stroke={3} />
                    </span>
                  </button>
                ) : (
                  <span className="-m-2 grid h-11 w-11 shrink-0 place-items-center" role="img" aria-label={label}>
                    <span className="ds-check" data-on={row.paid ? "true" : "false"}>
                      <Icon name="check" size={16} stroke={3} />
                    </span>
                  </span>
                )}
                <span className={`min-w-0 flex-1 truncate font-medium ${row.paid ? "text-muted line-through" : ""}`}>{row.name}</span>
                {row.overdue ? (
                  <span className="shrink-0 text-meta text-warn" data-overdue="true">
                    Overdue
                  </span>
                ) : (
                  <span className="shrink-0 text-meta text-muted">{shortDay(row.date)}</span>
                )}
                <span className="shrink-0 font-medium tabular-nums">{dollars(row.totalCents)}</span>
              </div>
            );
          })}
        </div>
      ) : (
        <p className="text-muted-strong">No bills this month.</p>
      )}
    </section>
  );
}

function Goals({ goals, href }: { goals: Goal[]; href: string }) {
  return (
    <section aria-labelledby="goals-title" data-goals={goals.length}>
      <Sec id="goals-title" title="Goals" right={<More href={href} label="Open goals"><span className="sr-only">All goals</span></More>} />
      {goals.length ? (
        <div className="grid grid-cols-3 gap-2 rounded-card bg-surface px-2 py-4 shadow-raised">
          {goals.map((goal) => (
            <div key={goal.slug} className="flex min-w-0 flex-col items-center text-center" data-goal={goal.slug}>
              <Ring pct={goal.pct} color={goal.color} label={`${goal.name}, ${Math.round(goal.pct)}% there`} />
              <span className="mt-2 w-full truncate font-medium">{goal.name}</span>
              <span className="text-meta text-muted">{goal.monthlyCents ? `${dollars(goal.monthlyCents)} a month` : "Nothing monthly"}</span>
            </div>
          ))}
        </div>
      ) : (
        <p className="text-muted-strong">No goals yet.</p>
      )}
    </section>
  );
}

/** Desktop only: this month's latest transactions beside the plan. */
function Latest({ plan, href }: { plan: Plan; href: string }) {
  const bySlug = new Map(plan.buckets.map((bucket) => [bucket.slug, bucket]));
  return (
    <aside className="w-[360px] shrink-0 pt-1" aria-labelledby="latest-title" data-latest={plan.recent.length}>
      <div className="flex min-h-tap items-center justify-between">
        <h2 id="latest-title" className="text-section font-semibold">
          Latest
        </h2>
        <Link href={href} className="ds-focus inline-flex min-h-tap items-center font-medium text-accent">
          See all
        </Link>
      </div>
      {plan.recent.length ? (
        <div className="mt-1 rounded-card bg-surface px-4 py-1 shadow-raised">
          {plan.recent.map((row) => {
            const income = row.type === "income";
            const bucket = row.category ? bySlug.get(row.category) : undefined;
            return (
              <ListRow
                key={row.id}
                title={row.payee}
                icon={income ? "income" : bucket?.icon || "list"}
                ask={!income && !row.category}
                color={income ? "var(--gain)" : bucket?.color || "var(--data-slate)"}
                sub={`${shortDay(row.date)}${row.bucket ? ` · ${row.bucket}` : ""}`}
                value={`${income ? "+" : ""}${dollars(Math.abs(row.amountCents))}`}
                valueClass={income ? "gain" : undefined}
              />
            );
          })}
        </div>
      ) : (
        <p className="mt-1 text-muted-strong">Nothing yet this month.</p>
      )}
    </aside>
  );
}

function PlanSkeleton() {
  return (
    <div data-skeleton="plan" aria-busy="true" aria-label="Loading" className="space-y-3 px-5 pb-10 lg:max-w-[600px]">
      <Block height={318} radius={28} className="block" />
      <Block height={50} radius={25} className="block" />
      <Block height={240} radius={20} className="block" />
      <Block height={180} radius={20} className="block" />
    </div>
  );
}

/**
 * Edit plan: every budget in one sheet. Drag a bucket and the open amount and the split follow; each bucket shows its
 * three-month average. With no budgets saved yet it opens as the first plan, drafted from those averages. Over income,
 * Save is held. Cancel changes nothing; a failed save changes nothing and says so.
 */
function EditPlan({ plan, setup, onClose, onBills, onSaved }: { plan: Plan; setup: boolean; onClose: () => void; onBills: () => void; onSaved: () => Promise<void> }) {
  const [budgets, setBudgets] = useState<Record<string, number>>(() =>
    setup ? (draftBudgets(plan.buckets) as Record<string, number>) : Object.fromEntries(plan.buckets.map((bucket) => [bucket.slug, bucket.budgetCents])),
  );
  const [goals, setGoals] = useState<Record<string, number>>(() => Object.fromEntries(plan.goals.map((goal) => [goal.slug, goal.monthlyCents])));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const idempotency = useRef("");
  const sheetRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const [tops] = useState(() => ({
    buckets: Object.fromEntries(plan.buckets.map((bucket) => [bucket.slug, sliderMax(bucket.budgetCents, bucket.avgCents, budgets[bucket.slug])])),
    goals: Object.fromEntries(plan.goals.map((goal) => [goal.slug, sliderMax(goal.monthlyCents)])),
  }));
  const totals = planTotals({ incomeCents: plan.incomeCents, billsCents: plan.billsCents, goals, budgets });

  useEffect(() => {
    const node = sheetRef.current;
    const previous = document.activeElement as HTMLElement | null;
    const focusable = () => [...(node?.querySelectorAll<HTMLElement>("button, input, a[href]") ?? [])].filter((el) => !el.hasAttribute("disabled"));
    // The sheet itself takes focus, so no control shows a ring before Joe reaches for one.
    node?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const items = focusable();
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) {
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
      previous?.focus?.();
    };
  }, []);

  function edit() {
    // A changed plan is a new save, so it gets its own key.
    idempotency.current = "";
    setError("");
  }

  async function save() {
    if (totals.over || saving) return;
    setSaving(true);
    setError("");
    try {
      const response = await fetch("/api/finance/plan", {
        method: "PATCH",
        headers: { "content-type": "application/json", "idempotency-key": idempotency.current || (idempotency.current = crypto.randomUUID()) },
        body: JSON.stringify({ budgets, goals }),
      });
      if (!response.ok) throw new Error(String(response.status));
      await onSaved();
    } catch {
      setError("The plan didn’t save. Nothing changed.");
      setSaving(false);
    }
  }

  const open = totals.openCents;
  const parts = [
    { name: "Bills", value: plan.billsCents, color: "var(--line-strong)" },
    { name: "Goals", value: totals.goalsCents, color: "var(--muted)" },
    ...plan.buckets.map((bucket) => ({ name: bucket.name, value: budgets[bucket.slug] || 0, color: bucket.color })),
    { name: "Open", value: Math.max(0, open), color: "var(--line-strong)", hatch: true },
  ];
  const title = setup ? "Your first plan" : "Edit plan";

  return (
    <div className="fixed inset-0 z-40 font-outfit" data-edit-plan={setup ? "setup" : "edit"}>
      <button type="button" className="scrim scrim-enter absolute inset-0 cursor-default" aria-label={`Close ${title}`} tabIndex={-1} onClick={onClose} />
      <div ref={sheetRef} role="dialog" aria-modal="true" aria-labelledby="edit-plan-title" tabIndex={-1} className="ds-sheet text-ink outline-none">
        <div className="flex min-h-[52px] shrink-0 items-center justify-between px-5 pt-1">
          <h2 id="edit-plan-title" className="text-section font-semibold">
            {title}
          </h2>
          <button type="button" className="ds-focus -mr-2.5 grid h-11 w-11 place-items-center rounded-pill" aria-label="Close" onClick={onClose}>
            <Icon name="close" size={20} />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-3">
          <div className="flex items-end justify-between gap-3" aria-live="polite" data-open-cents={open} data-over={totals.over ? "true" : "false"}>
            <div className={`whitespace-nowrap text-[60px] font-semibold leading-[60px] tracking-[-0.05em] tabular-nums ${totals.over ? "text-warn" : ""}`}>
              <Money value={whole(totals.judged ? open : totals.plannedCents)} />
            </div>
            <div className={`pb-2 font-medium ${totals.over ? "text-warn" : "text-muted"}`}>
              {!totals.judged ? "planned, no income set" : totals.over ? "over your income" : open ? "still open" : "every dollar placed"}
            </div>
          </div>
          <StackBar label={`Income split: bills ${dollars(plan.billsCents)}, goals ${dollars(totals.goalsCents)}, buckets ${dollars(totals.flexCents)}, ${open < 0 ? `over by ${dollars(-open)}` : `open ${dollars(open)}`}`} parts={parts} />
          {setup ? <p className="mt-3 text-muted">{plan.averageMonths > 0 ? "Drafted from your last 3 months." : "No history yet, so every bucket starts at $0."}</p> : null}
          <div className="mt-3">
            {plan.buckets.map((bucket) => {
              const value = budgets[bucket.slug] || 0;
              const top = tops.buckets[bucket.slug];
              return (
                <div key={bucket.slug} className="flex items-start gap-3 border-t border-line pb-2 pt-3 first:border-t-transparent" data-edit-bucket={bucket.slug}>
                  <span className="ds-ico" style={{ "--c": bucket.color } as CSSProperties}>
                    <Icon name={bucket.icon} size={20} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <label htmlFor={`plan-${bucket.slug}`} className="flex items-center justify-between gap-3">
                      <span className="truncate font-medium">{bucket.name}</span>
                      <span className="text-figure-sm font-semibold tabular-nums" data-amount={value}>
                        {dollars(value)}
                      </span>
                    </label>
                    <input
                      id={`plan-${bucket.slug}`}
                      type="range"
                      className="ds-range"
                      min={0}
                      max={top}
                      step={STEP_CENTS}
                      value={value}
                      aria-valuetext={dollars(value)}
                      onChange={(event) => {
                        edit();
                        setBudgets((current) => ({ ...current, [bucket.slug]: Number(event.target.value) }));
                      }}
                      style={{ "--c": bucket.color, "--p": Math.min(100, (value / top) * 100) } as CSSProperties}
                    />
                    <span className="-mt-1.5 flex justify-between gap-3 text-meta text-muted">
                      <span data-average={bucket.avgCents ?? ""}>{bucket.avgCents == null ? "No history yet" : `You average ${dollars(bucket.avgCents)}`}</span>
                      {bucket.weekCapCents ? <span>{dollars(bucket.weekCapCents)} a week</span> : null}
                    </span>
                  </span>
                </div>
              );
            })}
          </div>
          {plan.goals.length ? (
            <>
              <h3 className="mb-1 mt-4 text-section font-semibold">Goals</h3>
              {plan.goals.map((goal) => {
                const value = goals[goal.slug] || 0;
                const top = tops.goals[goal.slug];
                return (
                  <div key={goal.slug} className="flex items-start gap-3 border-t border-line pb-2 pt-3 first:border-t-transparent" data-edit-goal={goal.slug}>
                    <span className="ds-ico" style={{ "--c": goal.color } as CSSProperties}>
                      <Icon name="flag" size={20} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <label htmlFor={`plan-goal-${goal.slug}`} className="flex items-center justify-between gap-3">
                        <span className="truncate font-medium">{goal.name}</span>
                        <span className="text-figure-sm font-semibold tabular-nums">{dollars(value)}</span>
                      </label>
                      <input
                        id={`plan-goal-${goal.slug}`}
                        type="range"
                        className="ds-range"
                        min={0}
                        max={top}
                        step={STEP_CENTS}
                        value={value}
                        aria-valuetext={`${dollars(value)} a month`}
                        onChange={(event) => {
                          edit();
                          setGoals((current) => ({ ...current, [goal.slug]: Number(event.target.value) }));
                        }}
                        style={{ "--c": goal.color, "--p": Math.min(100, (value / top) * 100) } as CSSProperties}
                      />
                    </span>
                  </div>
                );
              })}
            </>
          ) : null}
          <div className="mt-2">
            <ListRow icon="calendar" title="Bills" value={dollars(plan.billsCents)} chevron onClick={onBills} />
          </div>
        </div>
        <div className="shrink-0 px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-3">
          {error ? (
            <p className="mb-2 flex items-center gap-1.5 font-medium text-warn" role="alert">
              <Icon name="alert" size={18} />
              {error}
            </p>
          ) : null}
          <button
            type="button"
            className="ds-focus inline-flex min-h-[56px] w-full items-center justify-center rounded-pill bg-brand text-[17px] font-semibold text-on-brand disabled:opacity-40"
            disabled={totals.over || saving}
            onClick={() => void save()}
            data-save-plan={totals.over ? "held" : "ready"}
          >
            {saving ? "Saving…" : setup ? "Start this plan" : "Save plan"}
          </button>
        </div>
      </div>
    </div>
  );
}
