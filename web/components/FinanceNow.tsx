"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { createSkeletonGate, readSkeletonHold } from "../lib/skeleton-gate.mjs";
import { bucketColors, bucketIcon, bucketTiles } from "../lib/now.mjs";
import { Wordmark } from "./Brand";
import { FillTile } from "./FillTile";
import { FinanceTabs } from "./FinanceTabs";
import { ForecastPanel } from "./ForecastPanel";
import { HeroCard } from "./HeroCard";
import { Icon } from "./Icon";
import { Legend } from "./Legend";
import { ListRow } from "./ListRow";
import { useSkeletonHolds, useSkeletons } from "./LivePages";
import { Money } from "./Money";
import { Notice } from "./Notice";
import { Runway, type RunwayLine } from "./Runway";
import { SetAsidePanel } from "./SetAsidePanel";
import { SettingsLink } from "./SettingsLink";
import { NowSkeleton, RefreshBar } from "./Skeleton";
import { Ticks } from "./Ticks";

type Cap = { slug: string; name: string; spentCents: number; capCents: number | null };
type Recent = { id: string; payee: string; amountCents: number; meta: string; category: string | null; type: string; excluded?: boolean };
type DayEvent = { kind: "bill" | "payday"; name: string; amountCents: number | null; id?: string };
type Day = { date: string; day: number; label: string; events: DayEvent[] };
type Move = { kind: "caps" | "bill" | "stale"; title: string; why: string; action: string; billId: string | null; warn: boolean };
type NowPart = {
  today: string;
  empty: boolean;
  cashCents: number;
  billsCents: number;
  setAsideCents: number;
  safeCents: number;
  perDayCents: number;
  short: boolean;
  days: number;
  payday: string | null;
  calendar: Day[];
  runway: RunwayLine | null;
  move: Move | null;
  reviewCount: number;
};
type Body = { asOf: string; daysLeft: number | null; caps: Cap[]; recent: Recent[]; now: NowPart };
type Saved = { at: number; asOf: string; body: Body };
type Panel = "" | "forecast" | "setaside";

const CACHE = "joehub.finance.now";
const POLL_MS = 30_000;
const MOVE_ICON = { caps: "alert", bill: "calendar", stale: "status" } as const;

/** Whole dollars, rounded down so a figure never promises more than there is. */
function down(cents: number) {
  return Math.floor(cents / 100);
}

function dollars(cents: number) {
  const whole = Math.round(Math.abs(cents) / 100);
  return `${cents < 0 ? "−" : ""}$${whole.toLocaleString("en-US")}`;
}

function clock(ms: number) {
  return new Intl.DateTimeFormat("en-US", { timeZone: "America/Detroit", hour: "numeric", minute: "2-digit" }).format(ms);
}

function dayName(ymd: string) {
  const [year, month, day] = ymd.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(Date.UTC(year, month - 1, day));
}

function firstBusyDay(days: Day[]) {
  const at = days.findIndex((day) => day.events.length > 0);
  return at < 0 ? 0 : at;
}

/**
 * FV Finance Now: am I okay right now? In a fixed order: Safe to spend until payday (the hero), the one next move
 * and the Sort card, the days to payday, this week's buckets, and the next 30 days. One request feeds it all
 * (/api/finance/overview?now=1); the math is in lib/now.mjs.
 */
export function FinanceNow() {
  const router = useRouter();
  const search = useSearchParams();
  const skeletonOn = useSkeletons();
  const holdsOn = useSkeletonHolds();
  const hold = readSkeletonHold(search, holdsOn);
  const asOf = search.get("asOf") || "";
  const panelParam = search.get("panel");
  const panel: Panel = panelParam === "forecast" || panelParam === "setaside" ? panelParam : "";
  const [data, setData] = useState<Body | null>(null);
  const [phase, setPhase] = useState(skeletonOn ? "pending" : "ready");
  const [failed, setFailed] = useState(false);
  const [stale, setStale] = useState<"" | "offline" | "failed">("");
  const [savedAt, setSavedAt] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [wide, setWide] = useState(false);
  const [picked, setPicked] = useState<number | null>(null);
  const dataRef = useRef<Body | null>(null);
  const gateRef = useRef<ReturnType<typeof createSkeletonGate> | null>(null);
  const asOfRef = useRef(asOf);
  const loadedAt = useRef(0);
  const lastPanel = useRef<Panel>("");
  asOfRef.current = asOf;

  const show = useCallback((body: Body) => {
    dataRef.current = body;
    const gate = gateRef.current;
    if (gate && (gate.phase() === "pending" || gate.phase() === "skeleton")) gate.resolve();
    else setData(body);
  }, []);

  const load = useCallback(async () => {
    const params = new URLSearchParams({ now: "1" });
    if (asOfRef.current) params.set("asOf", asOfRef.current);
    if (dataRef.current) setRefreshing(true);
    try {
      const response = await fetch(`/api/finance/overview?${params.toString()}`, { cache: "no-store" });
      if (!response.ok) throw new Error(String(response.status));
      const body = (await response.json()) as Body;
      if (!body || !body.now) throw new Error("no now");
      const at = Date.now();
      loadedAt.current = at;
      setSavedAt(at);
      setStale("");
      setFailed(false);
      try {
        sessionStorage.setItem(CACHE, JSON.stringify({ at, asOf: asOfRef.current, body } satisfies Saved));
      } catch {
        /* the snapshot is best-effort */
      }
      show(body);
    } catch {
      if (dataRef.current) setStale(navigator.onLine ? "failed" : "offline");
      else if (gateRef.current) gateRef.current.fail();
      else setFailed(true);
    } finally {
      setRefreshing(false);
    }
  }, [show]);

  useEffect(() => {
    let cached: Saved | null = null;
    try {
      const raw = sessionStorage.getItem(CACHE);
      const parsed = raw ? (JSON.parse(raw) as Saved) : null;
      if (parsed && parsed.body && parsed.body.now && parsed.asOf === asOfRef.current && hold !== "skel" && hold !== "error") cached = parsed;
    } catch {
      /* ignore a bad snapshot */
    }
    if (cached) {
      dataRef.current = cached.body;
      setData(cached.body);
      setSavedAt(cached.at);
    }
    let unsub = () => {};
    if (skeletonOn) {
      const gate = createSkeletonGate();
      gateRef.current = gate;
      unsub = gate.subscribe((snap: { phase: string }) => {
        setPhase(snap.phase);
        if (snap.phase === "ready" && dataRef.current) setData(dataRef.current);
      });
      if (hold === "skel") gate.force("skeleton");
      else if (hold === "error") gate.force("error");
      else gate.start({ cached: Boolean(cached) });
    }
    if (hold !== "skel" && hold !== "error") {
      if (!navigator.onLine && cached) setStale("offline");
      void load();
    }
    return () => {
      unsub();
      gateRef.current?.stop();
    };
  }, [load, skeletonOn, hold]);

  // A refresh while the screen is up, never more than every 30 seconds (the API is rate limited).
  useEffect(() => {
    if (hold === "skel" || hold === "error") return;
    const fresh = () => Date.now() - loadedAt.current < 5000;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible" && !fresh()) void load();
    };
    const onOffline = () => {
      if (dataRef.current) setStale("offline");
    };
    const onOnline = () => void load();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
    };
  }, [load, hold]);

  // Closing a panel can leave new figures behind (an income edited, a set-aside used): read them again.
  useEffect(() => {
    if (lastPanel.current && !panel) void load();
    lastPanel.current = panel;
  }, [panel, load]);

  useEffect(() => {
    const media = window.matchMedia("(min-width: 1024px)");
    const apply = () => setWide(media.matches);
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, []);

  function retry() {
    setFailed(false);
    gateRef.current?.start();
    void load();
  }

  function setPanel(next: Panel) {
    if (next === panel) return;
    const params = new URLSearchParams(window.location.search);
    if (next) params.set("panel", next);
    else params.delete("panel");
    const query = params.toString();
    // A shallow history entry, so the iPhone back swipe closes the panel and it opens at once, even offline.
    window.history.pushState(null, "", query ? `/finance?${query}` : "/finance");
  }

  const withClock = (path: string) => (asOf ? `${path}${path.includes("?") ? "&" : "?"}asOf=${encodeURIComponent(asOf)}` : path);
  const now = data?.now || null;
  const empty = hold === "empty" || Boolean(now?.empty);
  const openPanel = data ? panel : "";
  const showError = !data && (failed || (skeletonOn && phase === "error"));

  const panelNode = (panelWide: boolean) =>
    openPanel === "forecast" ? (
      <ForecastPanel wide={panelWide} asOf={asOf} onClose={() => setPanel("")} />
    ) : openPanel === "setaside" ? (
      <SetAsidePanel wide={panelWide} asOf={asOf} onClose={() => setPanel("")} />
    ) : null;

  return (
    <main className="finance-type relative mx-auto w-full max-w-[1080px] font-outfit text-ink" data-ready={data ? "true" : showError ? "error" : "false"} data-now={showError ? "error" : !data ? "loading" : empty ? "empty" : now?.short ? "short" : "ok"}>
      <div className="relative">
        <header className="flex items-center justify-between px-5 pb-1 pt-2 lg:max-w-[600px]">
          <p className="text-meta text-muted">
            <Wordmark />
          </p>
          <SettingsLink />
        </header>
        {skeletonOn && refreshing && data ? <RefreshBar /> : null}
      </div>
      <h1 className="sr-only">Finance</h1>
      <FinanceTabs />
      {skeletonOn && phase === "skeleton" && !data ? <NowSkeleton /> : null}
      {showError ? (
        <div className="reveal px-5 pb-10 lg:max-w-[600px]" data-state="error">
          <Notice tone="warn" icon="alert" title="Finance didn’t load" body="Your data is safe. Try again in a moment." action="Retry" onAction={retry} />
        </div>
      ) : null}
      {data && now ? (
        <div className={wide ? "flex min-w-0 items-start gap-6 pr-5" : ""}>
          <div className="reveal min-w-0 flex-1 space-y-3 px-5 pb-10 lg:max-w-[600px] lg:pr-0" data-reveal="now">
            {stale && savedAt ? (
              <div className="flex min-h-tap items-center gap-3 rounded-card bg-surface px-4 py-3 shadow-raised" role="status" data-offline={stale}>
                <Icon name="offline" />
                <span className="flex-1 font-medium">
                  {stale === "offline" ? "Offline." : "Couldn’t refresh."} Showing {clock(savedAt)}.
                </span>
              </div>
            ) : null}
            {empty ? <EmptyHero /> : <SafeHero now={now} onForecast={() => setPanel("forecast")} onSetAside={() => setPanel("setaside")} onBills={() => router.push(withClock("/finance/bills"))} />}
            {!empty && now.move ? <NextMove move={now.move} href={moveHref(now.move, withClock)} /> : null}
            {now.reviewCount > 0 ? <SortCard count={now.reviewCount} href={withClock("/finance/transactions?review=1")} /> : null}
            {!empty ? <CalendarStrip days={now.calendar} picked={picked} onPick={setPicked} /> : null}
            <Buckets caps={data.caps} daysLeft={data.daysLeft} wide={wide} onOpen={(slug) => router.push(withClock(`/finance/spending?period=week&cat=${encodeURIComponent(slug)}`))} />
            {!empty && now.runway ? (
              <section className="rounded-card bg-surface p-4 shadow-raised" aria-labelledby="runway-title" data-runway-card="true">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <h2 id="runway-title" className="text-section font-semibold">
                      Next 30 days
                    </h2>
                    <p className={`text-meta ${now.runway.low.cents < 0 ? "text-warn" : "text-muted"}`} data-runway-low={now.runway.low.cents}>
                      Low {dollars(now.runway.low.cents)} on {dayName(now.runway.low.date)}
                    </p>
                  </div>
                  <button type="button" className="ds-focus grid h-11 w-11 place-items-center rounded-pill bg-well" aria-label="Open forecast" onClick={() => setPanel("forecast")}>
                    <Icon name="expand" size={20} />
                  </button>
                </div>
                <div className="mt-2">
                  <Runway line={now.runway} wide={wide} />
                </div>
              </section>
            ) : null}
          </div>
          {wide ? (openPanel ? panelNode(true) : <Latest recent={data.recent} caps={data.caps} href={withClock("/finance/transactions")} />) : null}
        </div>
      ) : null}
      {!wide ? panelNode(false) : null}
    </main>
  );
}

function moveHref(move: Move, withClock: (path: string) => string) {
  if (move.kind === "bill" && move.billId) return withClock(`/finance/bills/${encodeURIComponent(move.billId)}`);
  if (move.kind === "stale") return withClock("/finance/accounts");
  return withClock("/finance/spending?period=week");
}

function SafeHero({ now, onForecast, onSetAside, onBills }: { now: NowPart; onForecast: () => void; onSetAside: () => void; onBills: () => void }) {
  const safe = down(now.safeCents);
  const shown = Math.max(0, safe);
  const bills = Math.round(now.billsCents / 100);
  const aside = Math.round(now.setAsideCents / 100);
  const perDay = down(now.perDayCents);
  const notch = now.payday ? (
    <>
      <b>
        {now.days} {now.days === 1 ? "day" : "days"}
      </b>{" "}
      to payday
    </>
  ) : (
    <>
      <b>{now.days} days</b> · no payday
    </>
  );
  const caption = now.short ? (
    <span className="inline-flex items-center gap-1.5" data-short="true">
      <Icon name="alert" size={18} />
      <span>
        <b>{dollars(-now.safeCents)} short</b> {now.payday ? "before payday" : "in 14 days"}
      </span>
    </span>
  ) : (
    <>
      <b>${perDay.toLocaleString("en-US")} a day</b> {now.payday ? "gets you there" : "for 14 days"}
    </>
  );
  return (
    <div data-hero="safe" data-safe-cents={now.safeCents} data-payday={now.payday || ""}>
      <HeroCard notch={notch} label="Safe to spend" value={<Money value={safe} />} caption={caption} action={{ label: "Open forecast", onClick: onForecast }}>
        <Ticks
          count={40}
          label={`Of ${dollars(now.cashCents)} in checking and wallet: ${dollars(shown * 100)} safe, ${dollars(now.billsCents)} bills first, ${dollars(now.setAsideCents)} set aside`}
          parts={[
            { value: shown, color: "var(--brand)" },
            { value: bills, color: "var(--hero-mid)" },
            { value: aside, color: "var(--hero-low)" },
          ]}
        />
        <Legend
          items={[
            { name: "Safe", value: `$${shown.toLocaleString("en-US")}`, color: "var(--brand)" },
            { name: "Bills first", value: `$${bills.toLocaleString("en-US")}`, color: "var(--hero-mid)", onClick: onBills, label: `Bills first, $${bills.toLocaleString("en-US")}. Open Bills` },
            { name: "Set aside", value: `$${aside.toLocaleString("en-US")}`, color: "var(--hero-low)", onClick: onSetAside, label: `Set aside, $${aside.toLocaleString("en-US")}. Open set-asides` },
          ]}
        />
      </HeroCard>
    </div>
  );
}

function EmptyHero() {
  return (
    <div data-hero="empty">
      <HeroCard notch={<b>Start here</b>} label="Safe to spend" value={<Money value={0} />} caption="Add a checking account to see your number">
        <Ticks count={40} label="No checking or wallet account yet" parts={[{ value: 1, color: "var(--hero-low)" }]} />
        <Link href="/finance/accounts" className="ds-focus mt-5 inline-flex min-h-tap items-center gap-2 rounded-pill bg-on-hero px-5 font-semibold text-hero">
          <Icon name="plus" size={20} />
          Add an account
        </Link>
      </HeroCard>
    </div>
  );
}

function NextMove({ move, href }: { move: Move; href: string }) {
  return (
    <Link href={href} className="ds-move ds-focus flex min-h-[68px] items-center gap-3 rounded-card bg-ink px-4 py-3 text-on-ink hover:text-on-ink focus:text-on-ink" data-next-move={move.kind}>
      <span className="grid h-10 w-10 shrink-0 place-items-center rounded-ds-sm" style={{ background: "color-mix(in srgb, var(--on-ink) 14%, transparent)" }} aria-hidden="true">
        <Icon name={MOVE_ICON[move.kind] || "status"} size={20} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block font-semibold leading-[22px]">{move.title}</span>
        <span className="block text-meta">{move.why}</span>
      </span>
      <span className="shrink-0 font-semibold">{move.action}</span>
    </Link>
  );
}

function SortCard({ count, href }: { count: number; href: string }) {
  return (
    <Link href={href} className="ds-sortcard ds-focus flex items-center gap-3.5 rounded-card bg-surface py-3 pl-4 pr-3 text-ink shadow-raised hover:text-ink focus:text-ink" data-sort-card={count}>
      <span className="grid h-11 w-11 shrink-0 place-items-center rounded-ds-sm bg-well" aria-hidden="true">
        <Icon name="swipe" size={20} />
      </span>
      <span className="flex-1 text-section font-semibold">{count} to sort</span>
      <span className="inline-flex min-h-tap items-center rounded-pill bg-ink px-5 font-semibold text-on-ink">Sort</span>
    </Link>
  );
}

function CalendarStrip({ days, picked, onPick }: { days: Day[]; picked: number | null; onPick: (at: number) => void }) {
  const at = picked == null || picked >= days.length ? firstBusyDay(days) : picked;
  const day = days[at];
  return (
    <section className="rounded-card bg-surface px-2 pb-3.5 pt-2 shadow-raised" aria-label="Days to payday" data-calendar={days.length}>
      <div className="ds-strip">
        {days.map((item, index) => (
          <button
            type="button"
            key={item.date}
            className="ds-day ds-focus"
            aria-pressed={index === at}
            aria-label={`${dayName(item.date)}${item.events.length ? `, ${item.events.map((event) => `${event.name}${event.amountCents ? ` ${dollars(event.amountCents)}` : ""}`).join(", ")}` : ", nothing due"}`}
            onClick={() => onPick(index)}
            data-day={item.date}
          >
            <small>{item.label}</small>
            <strong>{item.day}</strong>
            <span className="ds-pips" aria-hidden="true">
              {item.events.map((event, n) => (
                <span key={`${event.kind}${n}`} className="ds-pip" data-kind={event.kind} />
              ))}
            </span>
          </button>
        ))}
      </div>
      <div className="space-y-1 px-2.5 pt-2" aria-live="polite" data-day-events={day ? day.events.length : 0}>
        {day && day.events.length ? (
          day.events.map((event, n) => (
            <div key={`${event.kind}${n}`} className="flex items-center justify-between gap-3 font-medium">
              <span className="truncate">{event.name}</span>
              {event.amountCents ? (
                <span className={`shrink-0 tabular-nums ${event.kind === "payday" ? "text-gain" : ""}`}>
                  {event.kind === "payday" ? "+" : "−"}
                  {dollars(event.amountCents)}
                </span>
              ) : null}
            </div>
          ))
        ) : (
          <span className="font-medium">Nothing due</span>
        )}
      </div>
    </section>
  );
}

function Buckets({ caps, daysLeft, wide, onOpen }: { caps: Cap[]; daysLeft: number | null; wide: boolean; onOpen: (slug: string) => void }) {
  const tiles = bucketTiles(caps) as { slug: string; name: string; icon: string; color: string; capCents: number; leftCents: number; pct: number; over: boolean }[];
  if (!tiles.length) return null;
  return (
    <section aria-labelledby="week-title" data-buckets={tiles.length}>
      <div className="mb-1 mt-2 flex min-h-tap items-center justify-between">
        <h2 id="week-title" className="text-section font-semibold">
          This week
        </h2>
        {daysLeft != null ? <span className="text-muted-strong">{daysLeft === 1 ? "1 day left" : `${daysLeft} days left`}</span> : null}
      </div>
      <div className={`grid gap-2 ${wide ? "grid-cols-4" : "grid-cols-2"}`}>
        {tiles.map((tile) => (
          <FillTile
            key={tile.slug}
            icon={tile.icon}
            name={tile.name}
            color={tile.color}
            pct={tile.pct}
            over={tile.over}
            value={<Money value={Math.round(Math.abs(tile.leftCents) / 100)} />}
            sub={tile.over ? `over ${dollars(tile.capCents)}` : `left of ${dollars(tile.capCents)}`}
            onClick={() => onOpen(tile.slug)}
          />
        ))}
      </div>
    </section>
  );
}

/** Desktop only: this week's latest transactions beside Now, with a way into Activity. */
function Latest({ recent, caps, href }: { recent: Recent[]; caps: Cap[]; href: string }) {
  const colors = bucketColors(caps.map((cap) => cap.slug)) as Record<string, string>;
  const rows = recent.filter((row) => !row.excluded).slice(0, 10);
  return (
    <aside className="w-[360px] shrink-0 pt-1" aria-labelledby="latest-title" data-latest={rows.length}>
      <div className="flex min-h-tap items-center justify-between">
        <h2 id="latest-title" className="text-section font-semibold">
          Latest
        </h2>
        <Link href={href} className="ds-focus inline-flex min-h-tap items-center font-medium text-accent">
          See all
        </Link>
      </div>
      {rows.length ? (
        <div className="mt-1 rounded-card bg-surface px-4 py-1 shadow-raised">
          {rows.map((row) => {
            const income = row.type === "income";
            const slug = row.category || "uncategorized";
            return (
              <ListRow
                key={row.id}
                title={row.payee}
                icon={income ? "income" : bucketIcon(slug)}
                color={income ? "var(--gain)" : `var(--data-${colors[slug] || "slate"})`}
                sub={row.meta}
                value={`${income ? "+" : ""}${dollars(Math.abs(row.amountCents))}`}
                valueClass={income ? "gain" : undefined}
              />
            );
          })}
        </div>
      ) : (
        <p className="mt-1 text-muted-strong">Nothing yet this week.</p>
      )}
    </aside>
  );
}
