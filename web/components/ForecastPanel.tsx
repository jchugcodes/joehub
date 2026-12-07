"use client";

import { useCallback, useEffect, useState } from "react";
import { Block, LoadError, TextLine } from "./Skeleton";

type Unknown = { kind: string; billId: string; name: string; detail: string };
type Event = { date: string; kind: string; name: string; billId: string; amountCents: number; balanceCents: number };
export type Forecast = {
  today: string;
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
const ALERT = { color: "var(--chart-negative)" };
const SHOWN = 8;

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

/** The 30-day cashflow panel body: where cash lands, the lowest point, what comes out, and what is not counted. */
export function ForecastBody({ asOf }: { asOf: string }) {
  const [forecast, setForecast] = useState<Forecast | null>(null);
  const [failed, setFailed] = useState(false);
  const [all, setAll] = useState(false);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      const response = await fetch(`/api/finance/forecast${asOf ? `?asOf=${encodeURIComponent(asOf)}` : ""}`, { cache: "no-store" });
      if (!response.ok) throw new Error(String(response.status));
      setForecast((await response.json()) as Forecast);
    } catch {
      setFailed(true);
    }
  }, [asOf]);

  useEffect(() => {
    void load();
  }, [load]);

  if (failed) return <LoadError onRetry={() => void load()} />;
  if (!forecast) return <Loading />;
  if (forecast.empty || forecast.endCents == null || forecast.startCents == null) {
    return (
      <div className="px-5 py-10 text-center" data-forecast="empty">
        <p className="text-body">No cash accounts to forecast from.</p>
        <p className="mt-1 text-meta text-muted">Add a checking or savings account on Accounts.</p>
      </div>
    );
  }

  const events = all ? forecast.events : forecast.events.slice(0, SHOWN);
  const lowest = forecast.lowest;
  return (
    <div className="px-5 py-5" data-forecast="ready" data-end={forecast.endCents} data-lowest={lowest ? lowest.balanceCents : ""}>
      <p className="text-meta text-muted">In {forecast.days} days · {day(forecast.end)}</p>
      <p className="mt-2 text-ui-40 font-normal leading-none tracking-tight tabular-nums text-ink" style={forecast.endCents < 0 ? ALERT : undefined} data-forecast-end>
        {money(forecast.endCents)}
      </p>
      <p className="mt-2 text-meta text-muted">
        From {money(forecast.startCents)} in cash today
        {forecast.asOf ? ` (balances as of ${asOfLabel(forecast.asOf)})` : ""}
      </p>
      {forecast.stale ? (
        <p className="mt-3 rounded-2xl border border-line px-3.5 py-3 text-meta text-muted" data-forecast-stale role="status">
          Not live: {forecast.staleAccounts.join(", ")} {forecast.staleAccounts.length === 1 ? "has" : "have"} an older balance, so this starts from the last one saved.
        </p>
      ) : null}

      {lowest ? (
        <div className="mt-6 flex items-baseline justify-between gap-3 border-t border-line pt-4" data-forecast-lowest>
          <span className="text-body text-ink">Lowest point</span>
          <span className="text-body font-medium tabular-nums" style={lowest.balanceCents < 0 ? ALERT : undefined}>
            {money(lowest.balanceCents)} <span className="font-normal text-muted">{lowest.date === forecast.today ? "today" : day(lowest.date)}</span>
          </span>
        </div>
      ) : null}

      <h3 className="mt-6 text-meta text-muted">Coming up</h3>
      {forecast.events.length ? (
        <ul className="mt-1 border-t border-line" data-forecast-events>
          {events.map((event, index) => (
            <li key={`${event.billId}-${event.date}-${index}`} className="flex min-h-[56px] items-center justify-between gap-3 border-b border-line py-2" data-forecast-event={event.billId}>
              <span className="min-w-0">
                <span className="block truncate text-body text-ink">{event.name}</span>
                <span className="block text-meta text-muted">{day(event.date)} · balance {money(event.balanceCents)}</span>
              </span>
              <span className="shrink-0 text-body font-medium tabular-nums text-ink">{money(event.amountCents)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-body text-muted" data-forecast-none>
          No bills in the next {forecast.days} days.
        </p>
      )}
      {forecast.events.length > SHOWN && !all ? (
        <button type="button" className="mt-2 min-h-11 text-meta font-medium text-muted" onClick={() => setAll(true)}>
          Show all {forecast.events.length}
        </button>
      ) : null}

      {forecast.unknowns.length ? (
        <div className="mt-6" data-forecast-unknowns>
          <h3 className="text-meta text-muted">Not counted</h3>
          <ul className="mt-1 border-t border-line">
            {forecast.unknowns.map((item) => (
              <li key={item.billId} className="border-b border-line py-3" data-forecast-unknown={item.billId}>
                <span className="block text-body text-ink">{item.name}</span>
                <span className="block text-meta text-muted">{item.detail}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <p className="mt-6 text-meta text-muted">Cash balances and recurring bills only. Income is not forecast.</p>
    </div>
  );
}
