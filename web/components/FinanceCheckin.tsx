"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { checkinHeading, checkinItems, dismiss, DISMISS_STORE, monthCheck, nextUp, todaysDismissals } from "../lib/checkin.mjs";
import { Icon } from "./Icon";
import { CheckinItemsSkeleton } from "./Skeleton";

type Month = { spentCents: number; planCents: number | null; day: number; days: number };
type Item = { id: string; kind: string; tone: "warn" | "plain"; icon: string; title: string; why: string; action: string; target: string; billId?: string };

const TILE = {
  warn: "bg-warn/10 text-warn",
  plain: "bg-accent/10 text-accent",
  good: "bg-gain/10 text-gain",
} as const;

function readDismissed(today: string): string[] {
  try {
    return todaysDismissals(JSON.parse(localStorage.getItem(DISMISS_STORE) || "[]"), today);
  } catch {
    return [];
  }
}

/**
 * FQ: the check-in at the top of Overview. How the month is going in one sentence with a pace bar, then up to
 * three things worth doing now, each one tap from where it gets done. The logic is in lib/checkin.mjs.
 * `ready` is false until the optional reads behind the items (bills, accounts, the review count) have settled,
 * so the list never reshuffles as they land.
 */
export function FinanceCheckin({
  today,
  month,
  planOn,
  caps,
  bills,
  accounts,
  reviewCount,
  ready,
  withClock,
}: {
  today: string;
  month: Month;
  planOn: boolean;
  caps: unknown[];
  bills: unknown[] | null;
  accounts: unknown[] | null;
  reviewCount: number | null;
  ready: boolean;
  withClock: (path: string) => string;
}) {
  const [dismissed, setDismissed] = useState<string[]>([]);
  useEffect(() => {
    setDismissed(readDismissed(today));
  }, [today]);

  const check = monthCheck(month, planOn) as { tone: string; text: string; bar: { fill: number; elapsedPercent: number; over: boolean } | null };
  const items = checkinItems({ today, caps, bills, accounts, reviewCount, dismissed }) as Item[];

  function hide(id: string) {
    const next = dismiss(readDismissed(today), id, today);
    setDismissed(next);
    try {
      localStorage.setItem(DISMISS_STORE, JSON.stringify(next));
    } catch {
      /* dismissal is best-effort */
    }
  }

  const hrefFor = (item: Item) =>
    item.target === "review"
      ? withClock("/finance/transactions?review=1")
      : item.target === "accounts"
        ? withClock("/finance/accounts")
        : item.target === "bill" && item.billId
          ? withClock(`/finance/bills/${encodeURIComponent(item.billId)}`)
          : withClock("/finance/spending?period=week");

  return (
    <section className="card mt-4 px-4 pb-2 pt-4" aria-labelledby="checkin-heading" data-checkin={ready ? (items.length ? items.length : "clear") : "loading"}>
      <h2 id="checkin-heading" className="text-meta font-medium text-muted">
        {checkinHeading(today)}
      </h2>
      <p className="mt-1.5 text-body text-ink" data-checkin-month={check.tone}>
        {check.text}
      </p>
      {check.bar ? (
        <span
          className="relative mt-3 block h-1.5 rounded-full bg-line"
          role="img"
          aria-label={`${check.bar.fill}% of plan spent, ${check.bar.elapsedPercent}% of the month gone`}
          data-checkin-bar={check.bar.over ? "over" : "under"}
        >
          <span className={`block h-full rounded-full ${check.bar.over ? "bg-warn" : "bg-brand"}`} style={{ width: `${check.bar.fill}%` }} />
          <span className="absolute -top-1 h-3.5 w-px bg-ink" style={{ left: `${check.bar.elapsedPercent}%` }} />
        </span>
      ) : null}
      <div className="mt-3 border-t border-line">
        {!ready ? (
          <CheckinItemsSkeleton />
        ) : items.length ? (
          <ul aria-label="Worth doing now">
            {items.map((item, index) => (
              <li key={item.id} className={`flex items-center ${index ? "border-t border-line" : ""}`} data-checkin-item={item.kind}>
                <Link href={hrefFor(item)} className="flex min-h-[56px] min-w-0 flex-1 items-center gap-3 py-2.5 text-left text-ink hover:text-ink focus:text-ink">
                  <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${TILE[item.tone]}`} aria-hidden="true">
                    <Icon name={item.icon} size={18} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-body text-ink">{item.title}</span>
                    <span className="mt-0.5 block text-meta text-muted">{item.why}</span>
                  </span>
                  <span className="shrink-0 text-body font-medium text-accent">{item.action}</span>
                </Link>
                <button
                  type="button"
                  onClick={() => hide(item.id)}
                  aria-label={`Dismiss for today: ${item.title}`}
                  className="-mr-2 ml-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-inactive hover:text-muted"
                  data-checkin-dismiss={item.id}
                >
                  <Icon name="close" size={16} />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <div className="flex min-h-[56px] items-center gap-3 py-2.5" data-checkin-clear="true">
            <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${TILE.good}`} aria-hidden="true">
              <Icon name="check" size={18} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-body text-ink">All caught up</span>
              <span className="mt-0.5 block truncate text-meta text-muted">{bills ? nextUp(bills, today) : "Nothing needs you right now"}</span>
            </span>
          </div>
        )}
      </div>
    </section>
  );
}
