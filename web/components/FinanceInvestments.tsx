"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { contributionsVsGains, dividendsLast12, holdingsByAccount, performanceRuns, planProgress } from "../lib/investments.mjs";
import { Wordmark } from "./Brand";
import { Block, LoadError, TextLine } from "./Skeleton";

type Position = { accountId: string; accountName: string; name: string; symbol?: string; valueCents: number; costCents?: number; asOf: string | null; stale: boolean };
type Point = { date: string; valueCents: number | null; contributedCents: number | null };
type Dividend = { date: string; name: string; amountCents: number };
type Target = { label: string; targetPct: number; currentPct?: number };
type Plan = { name: string; summary: string; targets: Target[]; updatedAt: string | null; stale: boolean };
type Snapshot = { at: string; asOf: string | null; stale: boolean; positions: Position[]; history: Point[]; dividends: Dividend[]; plan: Plan | null; empty: boolean };

function money(cents: number) {
  const [whole, frac] = (Math.abs(cents) / 100).toFixed(2).split(".");
  return `${cents < 0 ? "−" : ""}$${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${frac}`;
}

function signed(cents: number) {
  return `${cents > 0 ? "+" : ""}${money(cents)}`;
}

function tenthsText(tenths: number) {
  return `${(tenths / 10).toFixed(1)}%`;
}

function day(value: string | null) {
  if (!value) return "no date";
  const plain = /^\d{4}-\d{2}-\d{2}$/.test(value);
  return new Intl.DateTimeFormat("en-US", { timeZone: plain ? "UTC" : "America/Detroit", month: "short", day: "numeric", year: "numeric" }).format(new Date(plain ? `${value}T00:00:00Z` : value));
}

function monthName(key: string) {
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "long", year: "numeric" }).format(new Date(`${key}-01T00:00:00Z`));
}

/** The as-of line every figure carries. A stale one says Not live. */
function AsOf({ at, stale, label = "As of" }: { at: string | null; stale: boolean; label?: string }) {
  return (
    <p className="mt-1 text-meta text-muted">
      {label} {day(at)}
      {stale ? (
        <span data-not-live="true" className="ml-2 font-medium text-warn">
          Not live
        </span>
      ) : null}
    </p>
  );
}

function Section({ title, id, children }: { title: string; id: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id} data-section={id} className="mt-6">
      <h2 id={id} className="px-1 text-section font-medium">
        {title}
      </h2>
      <div className="card mt-2 px-4 py-4">{children}</div>
    </section>
  );
}

function Holdings({ positions, asOf, stale }: { positions: Position[]; asOf: string | null; stale: boolean }) {
  const view = holdingsByAccount(positions);
  return (
    <Section title="Holdings" id="holdings">
      <p className="text-meta text-muted">Total</p>
      <p className="mt-0.5 text-title font-medium tabular-nums" data-total={view.totalCents}>
        {money(view.totalCents)}
      </p>
      <AsOf at={asOf} stale={stale} />
      <div className="mt-3 divide-y divide-line">
        {view.groups.map((group) => (
          <div key={group.accountId} data-account={group.accountId} className="py-3">
            <div className="flex items-baseline justify-between gap-3">
              <h3 className="min-w-0 truncate text-body font-medium">{group.name}</h3>
              <p className="shrink-0 text-body font-medium tabular-nums">{money(group.valueCents)}</p>
            </div>
            <p className="mt-0.5 text-meta text-muted tabular-nums">{tenthsText(group.tenths)} of total</p>
            <ul className="mt-2 space-y-3">
              {group.positions.map((position: Position & { tenths: number }) => (
                <li key={`${position.accountId}-${position.name}`} data-position={position.name}>
                  <div className="flex items-baseline justify-between gap-3">
                    <p className="min-w-0 truncate text-body">
                      {position.name}
                      {position.symbol ? <span className="ml-2 text-meta text-muted">{position.symbol}</span> : null}
                    </p>
                    <p className="shrink-0 text-body tabular-nums">{money(position.valueCents)}</p>
                  </div>
                  <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-table-header dark:bg-white/10" aria-hidden="true">
                    <div className="h-full rounded-full bg-brand" style={{ width: `${position.tenths / 10}%` }} />
                  </div>
                  <p className="mt-1 text-meta text-muted tabular-nums" data-share={position.tenths}>
                    {tenthsText(position.tenths)} of total · as of {day(position.asOf)}
                    {position.stale ? (
                      <span data-not-live="true" className="ml-2 font-medium text-warn">
                        Not live
                      </span>
                    ) : null}
                  </p>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </Section>
  );
}

function LineChart({ history }: { history: Point[] }) {
  const { runs, recorded, gaps } = performanceRuns(history);
  if (recorded === 0) return <p className="text-body text-muted">No values recorded yet.</p>;
  const w = 340;
  const h = 130;
  const pad = 6;
  const all = runs.flat();
  const days = all.map((point) => Date.parse(`${point.date}T00:00:00Z`));
  const values = all.map((point) => point.valueCents as number);
  const x0 = Math.min(...days);
  const x1 = Math.max(...days);
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const x = (date: string) => (x1 === x0 ? w / 2 : pad + ((Date.parse(`${date}T00:00:00Z`) - x0) / (x1 - x0)) * (w - pad * 2));
  const y = (value: number) => (hi === lo ? h / 2 : h - pad - ((value - lo) / (hi - lo)) * (h - pad * 2));
  return (
    <div>
      <svg viewBox={`0 0 ${w} ${h}`} className="h-[130px] w-full" role="img" aria-label="Portfolio value over time" data-runs={runs.length} data-gaps={gaps}>
        {runs.map((run) =>
          run.length === 1 ? (
            <circle key={run[0].date} cx={x(run[0].date)} cy={y(run[0].valueCents as number)} r="3" fill="var(--finance)" />
          ) : (
            <path
              key={run[0].date}
              d={run.map((point, index) => `${index ? "L" : "M"}${x(point.date).toFixed(1)},${y(point.valueCents as number).toFixed(1)}`).join(" ")}
              fill="none"
              stroke="var(--finance)"
              strokeWidth="2.2"
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          ),
        )}
      </svg>
      <p className="mt-1 flex justify-between text-meta text-muted">
        <span>{day(all[0].date)}</span>
        <span>{day(all[all.length - 1].date)}</span>
      </p>
      {gaps > 0 ? (
        <p className="mt-1 text-meta text-muted" data-gap-note="true">
          {gaps === 1 ? "One gap" : `${gaps} gaps`} in the record. The line is not filled in.
        </p>
      ) : null}
    </div>
  );
}

function Performance({ history, now }: { history: Point[]; now: number }) {
  const parts = contributionsVsGains(history);
  const last = history.length ? history[history.length - 1].date : null;
  const stale = false; // history points are past months by nature, never Not live
  const gain = parts ? parts.gainsCents : 0;
  const share = parts && parts.valueCents > 0 && gain >= 0 ? Math.round((parts.contributedCents / parts.valueCents) * 1000) / 10 : null;
  return (
    <Section title="Performance" id="performance">
      <LineChart history={history} />
      <AsOf at={last} stale={stale} label="Last recorded" />
      {parts ? (
        <div className="mt-4 border-t border-line pt-4" data-contrib="true">
          <p className="text-meta text-muted">Contributions vs gains, {day(parts.date)}</p>
          {share != null ? (
            <div className="mt-2 flex h-2 overflow-hidden rounded-full bg-table-header dark:bg-white/10" aria-hidden="true">
              <div className="h-full bg-brand" style={{ width: `${share}%` }} />
              <div className="h-full bg-gain" style={{ width: `${100 - share}%` }} />
            </div>
          ) : null}
          <dl className="mt-3 space-y-1.5 text-body">
            <div className="flex justify-between gap-3">
              <dt className="text-muted">Contributed</dt>
              <dd className="tabular-nums" data-contributed={parts.contributedCents}>{money(parts.contributedCents)}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted">Gains</dt>
              <dd className={`tabular-nums ${gain < 0 ? "text-warn" : "text-gain"}`} data-gains={gain}>{signed(gain)}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted">Value</dt>
              <dd className="font-medium tabular-nums">{money(parts.valueCents)}</dd>
            </div>
          </dl>
          {parts.since ? (
            <p className="mt-2 text-meta text-muted">
              Since {day(parts.since.date)}: {money(parts.since.contributedCents)} added, {signed(parts.since.gainsCents)} in gains.
            </p>
          ) : null}
        </div>
      ) : (
        <p className="mt-4 border-t border-line pt-4 text-body text-muted">Contributions are not recorded yet.</p>
      )}
    </Section>
  );
}

function Dividends({ dividends, asOf, stale, now }: { dividends: Dividend[]; asOf: string | null; stale: boolean; now: number }) {
  const view = dividendsLast12(dividends, now) as { totalCents: number; months: { key: string; totalCents: number; rows: Dividend[] }[] };
  return (
    <Section title="Dividends and income" id="dividends">
      <p className="text-meta text-muted">Last 12 months</p>
      <p className="mt-0.5 text-title font-medium tabular-nums" data-dividend-total={view.totalCents}>
        {money(view.totalCents)}
      </p>
      <AsOf at={asOf} stale={stale} label="Last updated" />
      {view.months.length === 0 ? (
        <p className="mt-3 text-body text-muted">No dividends recorded in the last 12 months.</p>
      ) : (
        <div className="mt-3 divide-y divide-line">
          {view.months.map((month) => (
            <div key={month.key} className="py-3" data-month={month.key}>
              <div className="flex justify-between gap-3 text-body font-medium">
                <h3>{monthName(month.key)}</h3>
                <p className="tabular-nums">{money(month.totalCents)}</p>
              </div>
              <ul className="mt-1 space-y-0.5">
                {month.rows.map((row) => (
                  <li key={`${row.date}-${row.name}`} className="flex justify-between gap-3 text-meta text-muted">
                    <span className="min-w-0 truncate">
                      {day(row.date)} · {row.name}
                    </span>
                    <span className="shrink-0 tabular-nums">{money(row.amountCents)}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </Section>
  );
}

function PlanCard({ plan }: { plan: Plan }) {
  const rows = planProgress(plan) as (Target & { diffPct: number | null })[];
  return (
    <Section title="Archer's plan" id="plan">
      <p className="text-body font-medium">{plan.name}</p>
      {plan.summary ? <p className="mt-1 text-body text-muted">{plan.summary}</p> : null}
      <AsOf at={plan.updatedAt} stale={plan.stale} label="Updated" />
      <ul className="mt-3 space-y-4">
        {rows.map((row) => (
          <li key={row.label} data-target={row.label}>
            <div className="flex items-baseline justify-between gap-3 text-body">
              <p className="min-w-0 truncate">{row.label}</p>
              <p className="shrink-0 tabular-nums" data-target-pct={row.targetPct}>
                {row.currentPct == null ? "Not recorded" : `${row.currentPct}%`}
                <span className="text-muted"> of {row.targetPct}%</span>
              </p>
            </div>
            <div className="relative mt-1.5 h-1.5 rounded-full bg-table-header dark:bg-white/10" aria-hidden="true">
              {row.currentPct != null ? <div className="h-full rounded-full bg-brand" style={{ width: `${row.currentPct}%` }} /> : null}
              <div className="absolute -top-1 h-3.5 w-0.5 rounded bg-ink" style={{ left: `calc(${row.targetPct}% - 1px)` }} />
            </div>
            <p className="mt-1 text-meta text-muted tabular-nums">
              {row.diffPct == null ? "Current share not recorded" : row.diffPct === 0 ? "On target" : `${Math.abs(row.diffPct)} points ${row.diffPct > 0 ? "over" : "under"} target`}
            </p>
          </li>
        ))}
      </ul>
      <p className="mt-4 text-meta text-muted">Archer owns this plan. This page only shows it.</p>
    </Section>
  );
}

function Skeleton() {
  return (
    <div data-skeleton="investments" aria-busy="true" className="mt-6 space-y-4">
      {[0, 1, 2].map((index) => (
        <div key={index} className="card px-4 py-4">
          <TextLine height={12} width={90} />
          <Block height={30} width={180} className="mt-3 block" />
          <Block height={index === 1 ? 130 : 64} className="mt-4 block" radius={12} />
        </div>
      ))}
    </div>
  );
}

export function FinanceInvestments() {
  const search = useSearchParams();
  const asOf = search.get("asOf") || "";
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      const response = await fetch(`/api/finance/investments${asOf ? `?asOf=${encodeURIComponent(asOf)}` : ""}`, { cache: "no-store" });
      if (!response.ok) throw new Error("investments");
      setSnapshot((await response.json()) as Snapshot);
    } catch {
      setFailed(true);
    }
  }, [asOf]);

  useEffect(() => {
    load();
  }, [load]);

  // The server's clock (the asOf pin in previews and tests), so "Not live" and the 12 months agree with the API.
  const now = snapshot ? Date.parse(snapshot.at) : Date.now();
  const state = failed && !snapshot ? "error" : !snapshot ? "loading" : snapshot.empty ? "empty" : "ready";

  return (
    <main className="finance-type min-w-0 px-5 pb-10 text-ink lg:max-w-[600px]" data-investments={state} data-ready={snapshot ? "true" : undefined}>
      <header className="pt-2">
        <p className="text-meta text-muted">
          <Wordmark />
        </p>
        <h1 className="text-title font-medium">Investments</h1>
        <p className="mt-1 text-body text-muted">Read-only. Archer keeps these figures.</p>
        <p className="mt-2 text-meta">
          <Link href="/finance" className="text-accent">
            Back to Finance
          </Link>
        </p>
      </header>
      {state === "loading" ? <Skeleton /> : null}
      {state === "error" ? <LoadError onRetry={load} /> : null}
      {state === "empty" ? (
        <div className="py-16 text-center" data-state="empty">
          <p className="text-section font-medium">No investments yet</p>
          <p className="mt-2 text-body text-muted">Archer has not sent any figures. They show here once he does.</p>
        </div>
      ) : null}
      {state === "ready" && snapshot ? (
        <>
          {snapshot.positions.length ? (
            <Holdings positions={snapshot.positions} asOf={snapshot.asOf} stale={snapshot.stale} />
          ) : (
            <Section title="Holdings" id="holdings">
              <p className="text-body text-muted">No holdings recorded yet.</p>
            </Section>
          )}
          <Performance history={snapshot.history} now={now} />
          <Dividends dividends={snapshot.dividends} asOf={snapshot.asOf} stale={snapshot.stale} now={now} />
          {snapshot.plan ? (
            <PlanCard plan={snapshot.plan} />
          ) : (
            <Section title="Archer's plan" id="plan">
              <p className="text-body text-muted">Archer has not shared a plan yet.</p>
            </Section>
          )}
        </>
      ) : null}
    </main>
  );
}
