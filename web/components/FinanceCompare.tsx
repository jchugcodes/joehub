"use client";

import { useCallback, useEffect, useState } from "react";
import { changeText, figureText as figure } from "../lib/compare-view.mjs";
import { money } from "../lib/finance.mjs";
import { Icon } from "./Icon";
import { LoadError } from "./Skeleton";

type ComparePeriod = { key: string; label: string; range: string; hasData: boolean; spentCents: number | null };
type CompareRow = { slug: string; name: string; values: Array<number | null>; changeCents: number | null };
type Compare = {
  period: "week" | "month";
  anchor: string;
  previousAnchor: string | null;
  nextAnchor: string | null;
  inProgress: boolean;
  periods: ComparePeriod[];
  totalChangeCents: number | null;
  rows: CompareRow[];
};

/** Spending's week or month set against the one before it (and, for months, the same month a year back). */
export function FinanceCompare({ period, startAnchor, asOf }: { period: "week" | "month"; startAnchor: string; asOf: string }) {
  const [anchor, setAnchor] = useState(startAnchor);
  const [data, setData] = useState<Compare | null>(null);
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ period });
    if (anchor) params.set("anchor", anchor);
    if (asOf) params.set("asOf", asOf);
    setFailed(false);
    fetch(`/api/finance/spending/compare?${params.toString()}`, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("compare");
        setData((await response.json()) as Compare);
      })
      .catch((error) => {
        if (!controller.signal.aborted && error) setFailed(true);
      });
    return () => controller.abort();
  }, [period, anchor, asOf, tick]);

  const retry = useCallback(() => setTick((value) => value + 1), []);
  const unit = period === "week" ? "week" : "month";

  if (failed) return <LoadError onRetry={retry} />;
  if (!data) {
    return (
      <div className="px-5 py-4" data-compare="loading" aria-busy="true">
        <div className="h-5 w-40 rounded bg-table-header" />
        <div className="mt-5 h-9 w-32 rounded bg-table-header" />
        <div className="mt-6 space-y-5">
          {[0, 1, 2, 3].map((item) => (
            <div key={item} className="h-10 rounded bg-table-header" />
          ))}
        </div>
      </div>
    );
  }

  const [current, previous] = data.periods;
  const settled = data.anchor === (anchor || data.anchor);
  const headline = current.hasData ? money(current.spentCents ?? 0) : "No data";
  const line = !previous.hasData
    ? `No data for ${previous.label}`
    : !current.hasData
      ? `Nothing recorded for ${current.label}`
      : data.totalChangeCents === 0
        ? `Same as ${previous.label} · ${money(previous.spentCents ?? 0)}`
        : `${money(Math.abs(data.totalChangeCents ?? 0))} ${(data.totalChangeCents ?? 0) > 0 ? "more" : "less"} than ${previous.label} · ${money(previous.spentCents ?? 0)}`;
  const nothing = !data.periods.some((item) => item.hasData);

  return (
    <div className="px-5 py-4" data-compare="ready" data-compare-period={data.period} data-compare-anchor={data.anchor} data-compare-total={current.spentCents ?? ""} data-state={nothing ? "empty" : undefined} aria-busy={!settled}>
      <div className="-mx-3 flex items-center justify-between gap-2">
        <button type="button" aria-label={`Previous ${unit}`} disabled={!data.previousAnchor} className="grid h-11 w-11 shrink-0 place-items-center disabled:opacity-40" onClick={() => data.previousAnchor && setAnchor(data.previousAnchor)}>
          <Icon name="back" size={18} />
        </button>
        <div className="min-w-0 text-center">
          <h3 className="text-body font-medium">{current.label}</h3>
          <p className="text-meta text-muted">{current.range === current.label ? "" : current.range}{data.inProgress ? `${current.range === current.label ? "" : " · "}so far` : ""}</p>
        </div>
        <button type="button" aria-label={data.nextAnchor ? `Next ${unit}` : `Next ${unit}, unavailable`} disabled={!data.nextAnchor} className="grid h-11 w-11 shrink-0 place-items-center disabled:opacity-40" onClick={() => data.nextAnchor && setAnchor(data.nextAnchor)}>
          <Icon name="chevron" size={18} />
        </button>
      </div>
      <section className="pt-5" data-compare-head="true">
        <p className="text-meta text-muted">Spent</p>
        <p className="mt-1 text-ui-40 font-normal leading-none tracking-tight tabular-nums" data-compare-current={current.spentCents ?? ""}>{headline}</p>
        <p className="mt-1 text-meta text-muted" data-compare-line="true">{line}</p>
        {data.inProgress && period === "month" ? <p className="mt-1 text-meta text-muted">Earlier months run through the same day.</p> : null}
        {data.inProgress && period === "week" ? <p className="mt-1 text-meta text-muted">This week is not over. Last week is the whole week.</p> : null}
      </section>
      {nothing ? (
        <p className="py-14 text-center text-body text-muted" data-state="empty">No spending recorded for these {unit}s.</p>
      ) : (
        <>
          <h3 className="mt-6 flex items-baseline justify-between gap-3 text-meta text-muted">
            <span>By bucket</span>
            <span>vs {previous.label}</span>
          </h3>
          <ul className="mt-1 border-t border-line" aria-label="Buckets compared" data-compare-rows="true">
            {data.rows.length === 0 ? (
              <li className="border-b border-line py-6 text-center text-body text-muted" data-state="empty">No bucket has spending in these {unit}s.</li>
            ) : null}
            {data.rows.map((row) => (
              <li key={row.slug} className="border-b border-line py-3" data-compare-row={row.slug}>
                <div className="flex items-baseline justify-between gap-3">
                  <span className="min-w-0 truncate text-body">{row.name}</span>
                  <span className="shrink-0 text-body font-medium tabular-nums" data-compare-change={row.changeCents ?? ""}>{changeText(row.changeCents)}</span>
                </div>
                <p className="mt-0.5 flex flex-wrap gap-x-3 text-meta text-muted tabular-nums">
                  {data.periods.map((item, index) => (
                    <span key={item.key} data-compare-value={item.key}>{item.label} {figure(row.values[index])}</span>
                  ))}
                </p>
              </li>
            ))}
          </ul>
        </>
      )}
      {data.periods.length > 2 ? (
        <p className="mt-4 text-meta text-muted" data-compare-year="true">
          {data.periods[2].label}: {figure(data.periods[2].spentCents)}
        </p>
      ) : null}
    </div>
  );
}
