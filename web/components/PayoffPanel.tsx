"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Block, LoadError, TextLine } from "./Skeleton";
import { OverlayPanel } from "./OverlayPanel";
import { NEVER, payoffPlans } from "../lib/payoff.mjs";

type Debt = { id: string; name: string; type?: string; balanceCents: number; rateBps: number; minimumCents: number; zeroRate?: boolean };
type Unknown = { id: string; name: string; balanceCents: number; reason: string };
type Payoffs = { today: string; debts: Debt[]; unknown: Unknown[]; assumptions: string[]; empty: boolean };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function money(cents: number) {
  const abs = Math.abs(Math.round(cents));
  const text = abs % 100 ? (abs / 100).toFixed(2) : String(abs / 100);
  const [whole, frac] = text.split(".");
  return `${cents < 0 ? "−" : ""}$${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${frac ? `.${frac}` : ""}`;
}

function monthLabel(ym: string) {
  const [year, month] = ym.split("-").map(Number);
  return `${MONTHS[month - 1]} ${year}`;
}

function monthsLabel(months: number) {
  const years = Math.floor(months / 12);
  const rest = months % 12;
  if (!years) return `${months} mo`;
  return rest ? `${years} yr ${rest} mo` : `${years} yr`;
}

/** "150", "$1,200.50" or "" (no extra). Anything else is null: the panel keeps the last good amount. */
function extraFromInput(value: string) {
  const text = value.trim().replace(/[$,\s]/g, "");
  if (!text) return 0;
  if (!/^\d+(\.\d{0,2})?$/.test(text)) return null;
  const [whole, frac = ""] = text.split(".");
  const cents = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  return Number.isSafeInteger(cents) && cents <= 100_000_000 ? cents : null;
}

function Loading() {
  return (
    <div className="px-5 py-5" aria-busy="true" data-payoff="loading">
      <TextLine width="35%" />
      <Block height={52} className="mt-3" radius={16} />
      <div className="mt-8 space-y-6">
        <Block height={72} />
        <Block height={72} />
        <Block height={72} />
      </div>
    </div>
  );
}

/**
 * SB payoff plans: minimums only, avalanche and snowball side by side (stacked on a phone), each with its debt-free
 * month, total interest and the order the debts clear. The debts come from the read-only payoff route once; the extra
 * amount re-runs the same pure function in the page, so it updates at once and nothing is saved.
 */
export function PayoffPanel({ wide, asOf, onClose }: { wide: boolean; asOf: string; onClose: () => void }) {
  const [data, setData] = useState<Payoffs | null>(null);
  const [failed, setFailed] = useState(false);
  const [text, setText] = useState("");
  const good = useRef(0);
  const suffix = asOf ? `?asOf=${encodeURIComponent(asOf)}` : "";

  const load = useCallback(async () => {
    setFailed(false);
    try {
      const response = await fetch(`/api/finance/payoff${suffix}`, { cache: "no-store" });
      if (!response.ok) throw new Error("payoff");
      setData((await response.json()) as Payoffs);
    } catch {
      setFailed(true);
    }
  }, [suffix]);

  useEffect(() => {
    void load();
  }, [load]);

  const parsed = extraFromInput(text);
  if (parsed != null) good.current = parsed;
  const extraCents = good.current;
  const result = useMemo(() => (data ? payoffPlans(data.debts, { extraCents, today: data.today }) : null), [data, extraCents]);

  let content;
  if (failed) content = <LoadError onRetry={() => void load()} />;
  else if (!data || !result) content = <Loading />;
  else if (data.empty) {
    content = (
      <div className="px-5 py-10 text-center" data-payoff="empty">
        <p className="text-body">No debts.</p>
        <p className="mt-1 text-meta text-muted">Loans, cards and owed items on Accounts show up here.</p>
      </div>
    );
  } else {
    content = (
      <div className="px-5 py-5" data-payoff="ready">
        <label className="block">
          <span className="mb-1.5 block text-body">Extra per month</span>
          <input
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder="$0"
            aria-label="Extra per month"
            inputMode="decimal"
            autoComplete="off"
            aria-invalid={parsed == null || undefined}
            className="h-[52px] w-full rounded-2xl border border-line bg-surface px-4 text-base text-ink outline-none focus:border-2 focus:border-ink"
          />
        </label>
        {parsed == null ? (
          <p role="alert" className="mt-2 text-meta text-warn" data-payoff-invalid="true">
            Enter an amount like 150. Showing {money(extraCents)} a month.
          </p>
        ) : (
          <p className="mt-2 text-meta text-muted">Added to the minimums, not saved.</p>
        )}

        {result.plans.length ? (
          <div className="mt-6 grid gap-6 sm:grid-cols-3 sm:gap-4" data-payoff-plans="true">
            {result.plans.map((plan) => (
              <section key={plan.strategy} className="min-w-0 border-t border-line pt-3" data-plan={plan.strategy} data-months={plan.months ?? ""} data-debt-free={plan.debtFree ?? ""}>
                <h3 className="text-meta text-muted">{plan.label}</h3>
                <p className="mt-1 text-section font-medium tabular-nums text-ink" data-plan-date="true" style={plan.never ? { color: "var(--chart-negative)" } : undefined}>
                  {plan.never ? NEVER : plan.debtFree ? monthLabel(plan.debtFree) : monthsLabel(plan.months as number)}
                </p>
                <p className="text-meta text-muted tabular-nums" data-plan-interest="true">
                  {plan.never ? "Interest not known" : `${money(plan.totalInterestCents as number)} interest · ${monthsLabel(plan.months as number)}`}
                </p>
                <ol className="mt-3 border-t border-line">
                  {plan.payoffs.map((item: { id: string; name: string; month: number | null; never: boolean }) => (
                    <li key={item.id} className="flex min-h-11 items-center justify-between gap-2 border-b border-line py-2 text-meta" data-payoff-row={item.id}>
                      <span className="min-w-0 truncate text-ink">{item.name}</span>
                      <span className="shrink-0 tabular-nums text-muted">{item.never ? "Never" : monthsLabel(item.month as number)}</span>
                    </li>
                  ))}
                </ol>
              </section>
            ))}
          </div>
        ) : (
          <p className="mt-6 text-body text-muted" data-payoff-noplan="true">
            No debt has both a rate and a minimum payment yet, so there is nothing to compare.
          </p>
        )}

        {data.unknown.length ? (
          <div className="mt-8" data-payoff-unknown="true">
            <h3 className="text-meta text-muted">Unknown, not included</h3>
            <ul className="mt-1 border-t border-line">
              {data.unknown.map((item) => (
                <li key={item.id} className="border-b border-line py-3" data-payoff-unknown={item.id}>
                  <span className="flex items-baseline justify-between gap-3">
                    <span className="min-w-0 truncate text-body text-ink">{item.name}</span>
                    <span className="shrink-0 text-meta tabular-nums text-muted">{money(item.balanceCents)}</span>
                  </span>
                  <span className="block text-meta text-muted">{item.reason}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <div className="mt-8" data-payoff-assumptions="true">
          <h3 className="text-meta text-muted">Assumptions</h3>
          <ul className="mt-1 border-t border-line">
            {data.assumptions.map((line) => (
              <li key={line} className="border-b border-line py-2.5 text-meta text-muted">
                {line}
              </li>
            ))}
          </ul>
        </div>
      </div>
    );
  }

  return (
    <OverlayPanel wide={wide} title="Payoff plans" onClose={onClose}>
      <div data-panel="payoff">{content}</div>
    </OverlayPanel>
  );
}
