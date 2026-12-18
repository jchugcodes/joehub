"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { avalancheOrder, debtFree, extraMax, monthName, monthsText } from "../lib/wealth.mjs";
import { Wordmark } from "./Brand";
import { FinanceTabs } from "./FinanceTabs";
import { HeroCard } from "./HeroCard";
import { Icon } from "./Icon";
import { ListRow } from "./ListRow";
import { Money } from "./Money";
import { Notice } from "./Notice";
import { Ring } from "./Ring";
import { SettingsLink } from "./SettingsLink";
import { Block } from "./Skeleton";

type Point = { date: string; cents: number };
type NetWorth = {
  valueCents: number | null;
  points: Point[];
  historyStart: string | null;
  change: { deltaCents: number; since: string } | null;
  pace: { perDayCents: number; from: string; days: number } | null;
  ahead: Point[];
  zero: string | null;
};
type Goal = { slug: string; name: string; pct: number; color: string; monthlyCents: number; savedCents: number; targetCents: number; by: string; pace: "done" | "behind" | "on-track" | "open" };
type Debt = { id: string; name: string; balanceCents: number; rateBps: number; minimumCents: number; zeroRate?: boolean };
type Side = { key: string; label: string; totalCents: number; groups: { name: string; totalCents: number; count: number }[] };
type Wealth = {
  today: string;
  empty: boolean;
  netWorth: NetWorth;
  haveCents: number;
  oweCents: number;
  sides: Side[];
  goals: Goal[];
  debts: Debt[];
  unknownDebts: { id: string; name: string; balanceCents: number; reason: string }[];
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const STEP_CENTS = 500;

function dollars(cents: number) {
  return `${cents < 0 ? "−" : ""}$${Math.round(Math.abs(cents) / 100).toLocaleString("en-US")}`;
}

function shortDay(ymd: string) {
  return `${MONTHS[Number(ymd.slice(5, 7)) - 1]} ${Number(ymd.slice(8))}`;
}

/** The hero figure's size by its length ("−$129,192" is 9): the score size while it fits, a step down after. */
function heroSize(text: string) {
  if (text.length <= 7) return undefined;
  return text.length === 8 ? "text-[64px] leading-[68px] lg:text-score" : "text-[52px] leading-[60px] lg:text-score";
}

function percent(bps: number) {
  return `${(bps / 100).toFixed(bps % 100 ? (bps % 10 ? 2 : 1) : 0)}%`;
}

/**
 * FY Finance Wealth: am I getting ahead? Net worth with its history and the recent pace carried forward, Have and
 * Owe (each opens Accounts, where every account, debt term and balance is edited), the goals, and the debt-free
 * month with a lever for the extra payment. One request feeds it (/api/finance/overview?wealth=1&range=All); the math
 * is in lib/wealth.mjs. Nothing polls.
 */
export function FinanceWealth() {
  const router = useRouter();
  const search = useSearchParams();
  const asOf = search.get("asOf") || "";
  const [data, setData] = useState<Wealth | null>(null);
  const [failed, setFailed] = useState(false);
  const [wide, setWide] = useState(false);
  const asOfRef = useRef(asOf);
  asOfRef.current = asOf;

  const load = useCallback(async () => {
    const params = new URLSearchParams({ wealth: "1", range: "All" });
    if (asOfRef.current) params.set("asOf", asOfRef.current);
    try {
      const response = await fetch(`/api/finance/overview?${params.toString()}`, { cache: "no-store" });
      if (!response.ok) throw new Error(String(response.status));
      const body = (await response.json()) as { wealth?: Wealth };
      if (!body || !body.wealth) throw new Error("no wealth");
      setFailed(false);
      setData(body.wealth);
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
  const showError = !data && failed;

  return (
    <main className="finance-type relative mx-auto w-full max-w-[1080px] font-outfit text-ink" data-ready={data ? "true" : showError ? "error" : "false"} data-wealth={showError ? "error" : !data ? "loading" : data.empty ? "empty" : "ok"}>
      <header className="flex items-center justify-between px-5 pb-1 pt-2 lg:max-w-[600px]">
        <p className="text-meta text-muted">
          <Wordmark />
        </p>
        <SettingsLink />
      </header>
      <h1 className="sr-only">Wealth</h1>
      <FinanceTabs />
      {!data && !failed ? <WealthSkeleton /> : null}
      {showError ? (
        <div className="reveal px-5 pb-10 lg:max-w-[600px]" data-state="error">
          <Notice tone="warn" icon="alert" title="Wealth didn’t load" body="Your data is safe. Try again in a moment." action="Retry" onAction={() => { setFailed(false); void load(); }} />
        </div>
      ) : null}
      {data ? (
        <div className={wide ? "flex min-w-0 items-start gap-6 pr-5" : ""}>
          <div className="reveal min-w-0 flex-1 space-y-3 px-5 pb-10 lg:max-w-[600px] lg:pr-0" data-reveal="wealth">
            {data.empty ? (
              <Notice icon="finance" title="No accounts yet" body="Add an account to see your net worth." action="Add an account" onAction={() => router.push(withClock("/finance/accounts"))} />
            ) : (
              <>
                <NetWorthHero worth={data.netWorth} wide={wide} onAccounts={() => router.push(withClock("/finance/accounts"))} />
                <div className="grid grid-cols-2 gap-2" data-have-owe="true">
                  <Tile label="Have" cents={data.haveCents} href={withClock("/finance/accounts")} />
                  <Tile label="Owe" cents={data.oweCents} href={withClock("/finance/accounts")} />
                </div>
              </>
            )}
            <Goals goals={data.goals} href={withClock("/finance/goals")} withClock={withClock} />
            <DebtFree debts={data.debts} unknown={data.unknownDebts} today={data.today} accountsHref={withClock("/finance/accounts")} plansHref={withClock("/finance/accounts?payoff=1")} />
          </div>
          {wide && !data.empty ? <Sides sides={data.sides} href={withClock("/finance/accounts")} /> : null}
        </div>
      ) : null}
    </main>
  );
}

function NetWorthHero({ worth, wide, onAccounts }: { worth: NetWorth; wide: boolean; onAccounts: () => void }) {
  const value = worth.valueCents ?? 0;
  const days = worth.points.length >= 2 && worth.historyStart ? Math.round((Date.parse(worth.points[worth.points.length - 1].date) - Date.parse(worth.historyStart)) / 86_400_000) : 0;
  const notch = worth.zero ? (
    <>
      <b>Zero</b> by {monthName(worth.zero)}
    </>
  ) : days > 0 ? (
    <>
      <b>{days} days</b> tracked
    </>
  ) : (
    <b>Day one</b>
  );
  const change = worth.change;
  const caption = change ? (
    <span data-change={change.deltaCents}>
      <b>
        {change.deltaCents > 0 ? "+" : ""}
        {dollars(change.deltaCents)}
      </b>{" "}
      since {shortDay(change.since)}
    </span>
  ) : worth.historyStart ? (
    `History starts ${shortDay(worth.historyStart)}`
  ) : null;
  return (
    <div data-hero="net-worth" data-net-worth={value} data-zero={worth.zero || ""}>
      <HeroCard
        notch={notch}
        label="Net worth"
        value={
          // A long figure steps down so a six-figure balance with its sign still fits a phone.
          <span className={heroSize(dollars(value))}>
            <Money value={Math.round(value / 100)} />
          </span>
        } caption={caption} action={{ label: "See accounts", onClick: onAccounts }}>
        {worth.points.length >= 2 ? <NetTrend worth={worth} wide={wide} /> : null}
      </HeroCard>
    </div>
  );
}

/** The history as a solid line and the recent pace carried forward as a dotted one, with $0 marked when it is in view. */
function NetTrend({ worth, wide }: { worth: NetWorth; wide: boolean }) {
  const W = wide ? 540 : 310;
  const H = 120;
  const all = [...worth.points, ...worth.ahead];
  const day = (ymd: string) => Date.parse(`${ymd}T00:00:00Z`) / 86_400_000;
  const first = day(all[0].date);
  const span = day(all[all.length - 1].date) - first || 1;
  const values = all.map((point) => point.cents);
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const range = hi - lo || 1;
  const x = (ymd: string) => 4 + ((day(ymd) - first) / span) * (W - 8);
  const y = (cents: number) => 8 + (1 - (cents - lo) / range) * (H - 16);
  const path = (points: Point[]) => points.map((point, at) => `${at ? "L" : "M"}${x(point.date).toFixed(1)} ${y(point.cents).toFixed(1)}`).join("");
  const last = worth.points[worth.points.length - 1];
  const zeroInView = lo < 0 && hi > 0;
  const pace = worth.pace;
  const label = `Net worth from ${dollars(worth.points[0].cents)} on ${shortDay(worth.points[0].date)} to ${dollars(last.cents)} on ${shortDay(last.date)}.${pace ? ` The dotted line carries the last ${pace.days} days' pace, ${pace.perDayCents >= 0 ? "+" : "−"}${dollars(Math.abs(pace.perDayCents) * 30)} a month, forward.` : ""}`;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={label} className="mt-3.5 block overflow-visible" data-trend={worth.points.length} data-pace={pace ? pace.perDayCents : ""}>
      {zeroInView ? (
        <>
          <line x1="0" x2={W} y1={y(0)} y2={y(0)} stroke="var(--hero-muted)" strokeWidth="1" opacity=".6" />
          <text x="0" y={y(0) - 7} fontSize="13" fill="var(--hero-muted)">
            $0
          </text>
        </>
      ) : null}
      <path d={path(worth.points)} fill="none" stroke="var(--on-hero)" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
      {worth.ahead.length >= 2 ? <path d={path(worth.ahead)} fill="none" stroke="var(--on-hero)" strokeWidth="3" strokeLinecap="round" strokeDasharray="1 8" data-pace-line="true" /> : null}
      <circle cx={x(last.date)} cy={y(last.cents)} r="6" fill="var(--brand)" stroke="var(--hero)" strokeWidth="2" />
    </svg>
  );
}

function Tile({ label, cents, href }: { label: string; cents: number; href: string }) {
  return (
    <Link href={href} aria-label={`${label}, ${dollars(cents)}. Open accounts`} className="ds-focus block rounded-card bg-surface p-4 shadow-raised" data-tile={label.toLowerCase()}>
      <span className="flex items-center justify-between text-muted">
        {label}
        <Icon name="chevron" size={18} />
      </span>
      <span className="mt-1.5 block whitespace-nowrap text-figure font-semibold tabular-nums">
        <Money value={Math.round(cents / 100)} />
      </span>
    </Link>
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

function Goals({ goals, href, withClock }: { goals: Goal[]; href: string; withClock: (path: string) => string }) {
  return (
    <section aria-labelledby="wealth-goals" data-goals={goals.length}>
      <Sec id="wealth-goals" title="Goals" right={<More href={href} label="Open goals">All</More>} />
      {goals.length ? (
        <div className="grid grid-cols-3 gap-x-2 gap-y-4 rounded-card bg-surface px-2 py-4 shadow-raised">
          {goals.map((goal) => (
            <Link key={goal.slug} href={withClock(`/finance/goals/${encodeURIComponent(goal.slug)}`)} className="ds-focus flex min-w-0 flex-col items-center rounded-ds-md text-center" data-goal={goal.slug} data-pace={goal.pace}>
              <Ring pct={goal.pct} color={goal.color} label={`${goal.name}, ${Math.round(goal.pct)}% there${goal.pace === "behind" ? ", behind" : ""}`} />
              <span className="mt-2 w-full truncate font-medium">{goal.name}</span>
              {goal.pace === "behind" ? (
                <span className="inline-flex items-center gap-1 text-meta font-medium text-warn" data-behind="true">
                  <Icon name="alert" size={14} />
                  Behind
                </span>
              ) : (
                <span className="text-meta text-muted">{goal.pace === "done" ? "Done" : goal.by ? `by ${goal.by}` : goal.monthlyCents ? `${dollars(goal.monthlyCents)} a month` : "No date"}</span>
              )}
            </Link>
          ))}
        </div>
      ) : (
        <p className="text-muted-strong">No goals yet.</p>
      )}
    </section>
  );
}

function DebtFree({ debts, unknown, today, accountsHref, plansHref }: { debts: Debt[]; unknown: Wealth["unknownDebts"]; today: string; accountsHref: string; plansHref: string }) {
  const [extra, setExtra] = useState(0);
  const top = useMemo(() => extraMax(debts), [debts]);
  const plan = useMemo(() => debtFree(debts, extra, today), [debts, extra, today]);
  const order = useMemo(() => avalancheOrder(debts) as Debt[], [debts]);
  if (!debts.length && !unknown.length) {
    return (
      <section aria-labelledby="wealth-debt" data-debt-free="none">
        <Sec id="wealth-debt" title="Debt-free" />
        <div className="rounded-card bg-surface p-4 shadow-raised">
          <div className="text-figure font-semibold">Now</div>
          <p className="text-muted">No loans or cards to pay off.</p>
        </div>
      </section>
    );
  }
  const [head, ...rest] = order;
  const restTotal = rest.reduce((sum, debt) => sum + debt.balanceCents, 0);
  const rates = rest.map((debt) => debt.rateBps);
  return (
    <section aria-labelledby="wealth-debt" data-debt-free={plan ? (plan.never ? "never" : plan.month || "") : "unknown"}>
      <Sec id="wealth-debt" title="Debt-free" right={debts.length ? <More href={plansHref} label="Compare payoff plans">Plans</More> : null} />
      <div className="rounded-card bg-surface p-4 shadow-raised">
        {plan ? (
          <>
            <div className="flex items-baseline justify-between gap-3" aria-live="polite">
              {plan.never ? (
                <span className="inline-flex items-center gap-2 text-figure font-semibold text-warn" data-debt-month="never">
                  <Icon name="alert" size={24} />
                  Never
                </span>
              ) : (
                <span className="text-figure font-semibold tabular-nums" data-debt-month={plan.month || ""}>
                  {monthName(plan.month || "")}
                </span>
              )}
              {plan.never ? (
                <span className="font-medium text-warn">at this payment</span>
              ) : plan.soonerMonths ? (
                <span className="font-medium" data-sooner={plan.soonerMonths}>
                  {monthsText(plan.soonerMonths)} sooner
                </span>
              ) : null}
            </div>
            <label htmlFor="wealth-extra" className="mt-3.5 flex items-center justify-between">
              <span className="text-muted">Extra each month</span>
              <span className="font-semibold tabular-nums" data-extra={extra}>
                {dollars(extra)}
              </span>
            </label>
            <input
              id="wealth-extra"
              type="range"
              className="ds-range"
              min={0}
              max={top}
              step={STEP_CENTS}
              value={extra}
              aria-valuetext={`${dollars(extra)} extra a month`}
              onChange={(event) => setExtra(Number(event.target.value))}
              style={{ "--c": "var(--brand)", "--p": Math.min(100, (extra / top) * 100) } as CSSProperties}
            />
            {head ? <ListRow icon="finance" color="var(--data-slate)" title={head.name} sub={`${percent(head.rateBps)}, pay this first`} value={dollars(head.balanceCents)} data={{ "data-first-debt": head.id }} /> : null}
            {rest.length ? (
              <ListRow
                icon="list"
                color="var(--data-slate)"
                title={rest.length === 1 ? rest[0].name : `${rest.length} more debts`}
                sub={Math.min(...rates) === Math.max(...rates) ? percent(rates[0]) : `${percent(Math.min(...rates))} to ${percent(Math.max(...rates))}`}
                value={dollars(restTotal)}
              />
            ) : null}
          </>
        ) : (
          <p className="text-muted">Add a rate and a minimum payment to see the month.</p>
        )}
        {unknown.length ? (
          <Link href={accountsHref} className="ds-focus mt-1 flex min-h-tap items-center gap-2 border-t border-line pt-2 font-medium" data-unknown-debts={unknown.length}>
            <Icon name="alert" size={18} className="text-warn" />
            <span className="flex-1">
              {unknown.length === 1 ? `${unknown[0].name} needs` : `${unknown.length} debts need`} a rate or minimum
            </span>
            <Icon name="chevron" size={18} className="text-muted" />
          </Link>
        ) : null}
      </div>
    </section>
  );
}

/** Desktop only: Have and Owe by group beside Wealth, with a way into Accounts. */
function Sides({ sides, href }: { sides: Side[]; href: string }) {
  return (
    <aside className="w-[360px] shrink-0 pt-1" aria-labelledby="sides-title" data-sides={sides.length}>
      <div className="flex min-h-tap items-center justify-between">
        <h2 id="sides-title" className="text-section font-semibold">
          Accounts
        </h2>
        <Link href={href} className="ds-focus inline-flex min-h-tap items-center font-medium text-accent">
          Open
        </Link>
      </div>
      {sides.map((side, at) => (
        <div key={side.key} className={`${at ? "mt-3" : "mt-1"} rounded-card bg-surface px-4 py-1 shadow-raised`}>
          <div className="flex min-h-tap items-center justify-between font-semibold">
            <span>{side.label}</span>
            <span className="tabular-nums">{dollars(side.totalCents)}</span>
          </div>
          {side.groups.map((group) => (
            <ListRow key={group.name} title={group.name} sub={group.count === 1 ? "1 account" : `${group.count} accounts`} value={dollars(group.totalCents)} />
          ))}
        </div>
      ))}
    </aside>
  );
}

function WealthSkeleton() {
  return (
    <div data-skeleton="wealth" aria-busy="true" aria-label="Loading" className="space-y-3 px-5 pb-10 lg:max-w-[600px]">
      <Block height={300} radius={28} className="block" />
      <div className="grid grid-cols-2 gap-2">
        <Block height={96} radius={20} className="block" />
        <Block height={96} radius={20} className="block" />
      </div>
      <Block height={170} radius={20} className="block" />
      <Block height={220} radius={20} className="block" />
    </div>
  );
}
