"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { money, weekStart } from "../lib/finance.mjs";
import { historyRowHref, historyView } from "../lib/history-view.mjs";
import { txnAmount, txnLine } from "../lib/transactions-view.mjs";
import { Wordmark } from "./Brand";
import { FinanceTabs } from "./FinanceTabs";
import { Icon } from "./Icon";
import { Block, LoadError, TextLine } from "./Skeleton";

type Row = {
  id: string;
  payee: string;
  amountCents: number;
  date: string;
  category: string | null;
  type: string;
  meta: string;
  corrected: boolean;
  excluded?: boolean;
  original: unknown;
  latest: unknown;
  correction: unknown;
};

type History = { name: string; today: string; hidden: string[]; rows: Row[] };

/** History by name: one lead figure, a monthly spend chart, and every transaction under the name. */
export function FinanceHistory() {
  const search = useSearchParams();
  const asOf = search.get("asOf") || "";
  const name = (search.get("name") || "").trim();
  const [data, setData] = useState<History | null>(null);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const ticket = useRef(0);

  const load = useCallback(async () => {
    const mine = ++ticket.current;
    const params = new URLSearchParams({ name });
    if (asOf) params.set("asOf", asOf);
    try {
      const response = await fetch(`/api/finance/transactions?${params.toString()}`, { cache: "no-store" });
      if (!response.ok) throw new Error("history");
      const body = (await response.json()) as History;
      if (mine !== ticket.current) return;
      setData(body);
      setFailed(false);
    } catch {
      // Only the latest request may show the error; an older one that lost the race stays quiet.
      if (mine === ticket.current) setFailed(true);
    }
  }, [name, asOf]);

  useEffect(() => {
    if (!name) return;
    setFailed(false);
    void load();
  }, [load, revision, name]);

  const hidden = new Set(data?.hidden || []);
  const view = data ? historyView(data.rows, hidden, data.today) : null;
  const backHref = asOf ? `/finance/transactions?asOf=${encodeURIComponent(asOf)}` : "/finance/transactions";

  return (
    <main className="finance-type relative mx-auto w-full min-w-0 max-w-[1080px] text-ink" data-history={!name ? "empty" : failed ? "error" : !data ? "loading" : data.rows.length ? "list" : "empty"} data-ready={data ? "true" : undefined}>
      <header className="px-5 pt-2 lg:max-w-[600px]">
        <p className="text-meta text-muted"><Wordmark /></p>
        <h1 className="text-title font-medium">History</h1>
      </header>
      <div className="mt-3">
        <FinanceTabs />
      </div>
      <div className="min-w-0 px-5 pb-10 lg:max-w-[600px]">
        <Link href={backHref} className="-ml-2 mt-1 inline-flex min-h-11 items-center gap-1 px-2 text-body text-accent" data-history-back="">
          <Icon name="back" size={16} />
          Transactions
        </Link>
        {!name ? (
          <p className="py-16 text-center text-body" data-state="empty">Choose a transaction to see its history.</p>
        ) : failed ? (
          <LoadError onRetry={() => setRevision((value) => value + 1)} />
        ) : !data || !view ? (
          <div data-skeleton="history" aria-busy="true">
            <TextLine height={12} width={140} />
            <Block height={40} width={150} className="mt-2 block" />
            <Block height={96} width={320} className="mt-6 block" />
          </div>
        ) : data.rows.length === 0 ? (
          <p className="py-16 text-center text-body" data-state="empty">No transactions under {data.name || name}.</p>
        ) : (
          <div className="reveal">
            <section data-headline="history" data-spent={view.leadCents} data-count={view.count}>
              <p className="text-meta text-muted" data-history-name="">{data.name}</p>
              <p className="mt-2 leading-none tabular-nums">
                <span className="text-ui-40 font-normal tracking-tight">{money(view.leadCents)}</span>
              </p>
              <p className="mt-2 text-meta text-muted">spent in the last 12 months · {view.count} {view.count === 1 ? "transaction" : "transactions"}</p>
            </section>
            <div className="mt-6" data-history-chart="" role="img" aria-label={`Spent on ${data.name} each month, last 12 months`}>
              <div className="flex h-24 items-end gap-1">
                {view.chart.map((item: { key: string; label: string; spentCents: number }) => (
                  <div key={item.key} className="flex h-full min-w-0 flex-1 items-end" data-month={item.key} data-spent={item.spentCents} title={`${item.label}: ${money(item.spentCents)}`}>
                    <div className="w-full rounded-t-sm bg-brand opacity-80" style={{ height: item.spentCents > 0 && view.maxCents > 0 ? `${Math.max(3, Math.round((item.spentCents / view.maxCents) * 100))}%` : "1px" }} />
                  </div>
                ))}
              </div>
              <div className="mt-1 flex justify-between text-meta text-muted">
                <span>{view.chart[0]?.label}</span>
                <span>{view.chart[view.chart.length - 1]?.label}</span>
              </div>
            </div>
            {view.months.map((month: { key: string; label: string; spentCents: number; rows: Row[] }) => (
              <section key={month.key} className="mt-6" data-month-group={month.key}>
                <div className="flex items-baseline justify-between gap-3">
                  <h3 className="text-meta text-muted">{month.label}</h3>
                  <p className="text-meta tabular-nums text-muted">{money(month.spentCents)}</p>
                </div>
                <ul className="mt-1 border-t border-line">
                  {month.rows.map((row) => (
                    <li key={row.id} className="border-b border-line">
                      <Link href={historyRowHref({ id: row.id, week: weekStart(row.date) }, asOf)} aria-label={`${row.payee}, ${row.date}`} data-txn={row.id} className="flex min-h-[60px] w-full min-w-0 items-center gap-3 py-2.5 text-ink">
                        <span className="min-w-0 flex-1">
                          <span className="flex items-baseline justify-between gap-3">
                            <span className="min-w-0 truncate text-body">{shortDay(row.date)}</span>
                            <span className={`shrink-0 text-body font-medium tabular-nums ${row.amountCents > 0 ? "text-gain" : ""}`}>{txnAmount(row.amountCents)}</span>
                          </span>
                          <span className="mt-0.5 block truncate text-meta text-muted" data-txn-line="">{txnLine(row, hidden)}</span>
                        </span>
                        <Icon name="chevron" size={16} className="shrink-0 text-inactive" />
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}
      </div>
    </main>
  );
}

function shortDay(ymd: string) {
  const parts = ymd.split("-");
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${names[Number(parts[1]) - 1]} ${Number(parts[2])}`;
}
