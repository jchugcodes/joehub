"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { showMonthBudget } from "../lib/live-pages.mjs";
import { createSkeletonGate, readSkeletonHold, SKELETON_DELAY_MS } from "../lib/skeleton-gate.mjs";
import { anyCents, billsRowSummary, billsStale, monthCashFlow, weekCapsNote, weekCapsSummary } from "../lib/overview-rows.mjs";
import { FinanceCheckin } from "./FinanceCheckin";
import { FinanceTabs } from "./FinanceTabs";
import { ForecastPanel } from "./ForecastPanel";
import { PayoffPanel } from "./PayoffPanel";
import { SetAsidePanel } from "./SetAsidePanel";
import { HeadlineCarousel, RANGES, type Headline, type HeadlineCard, type Range } from "./HeadlineCarousel";
import { IncomeSpent, type Flow } from "./IncomeSpent";
import { Icon } from "./Icon";
import { useProductionNav, useSkeletonHolds, useSkeletons } from "./LivePages";
import { OverlayPanel } from "./OverlayPanel";
import { LoadError, MonthSkeleton, OverviewSkeleton, RefreshBar } from "./Skeleton";
import { SettingsLink } from "./SettingsLink";
import { Wordmark } from "./Brand";

type Tone = "offline" | "reconnecting" | "back" | "";

type Cap = {
  slug: string;
  name: string;
  color: string;
  spentCents: number;
  capCents: number;
  state: string;
  percent: number | null;
  fill: number;
  tone: string;
  status: string;
};
type Recent = { id: string; payee: string; amountCents: number; meta: string; corrected: boolean; excluded?: boolean; category: string | null; type: string };
type Overview = {
  asOf: string;
  weekStart: string;
  label: string;
  current: boolean;
  daysLeft: number | null;
  previousWeek: string;
  nextWeek: string | null;
  netWorthCents: number;
  chart: {
    range: string;
    kind: string;
    caption: string;
    points: number[];
    axis?: { min: number; max: number; zero: number | null };
    changeTone?: "up" | "down" | "flat";
    startCents?: number;
    endCents?: number;
  };
  month: { label: string; spentCents: number; planCents: number | null; percent: number | null; day: number; days: number };
  flow?: Flow;
  metrics?: Headline;
  caps: Cap[];
  recent: Recent[];
  empty: boolean;
  checkin?: { accounts: unknown[] | null; reviewCount: number | null };
};

const CACHE = "joehub.finance.overview";

function dollars(cents: number) {
  const rounded = Math.round(cents);
  const whole = Math.trunc(Math.abs(rounded) / 100);
  return `${rounded < 0 ? "−" : ""}$${whole.toLocaleString("en-US")}`;
}

function centsPart(cents: number) {
  return String(Math.abs(Math.round(cents)) % 100).padStart(2, "0");
}

function money(cents: number, digits?: boolean, signed = false) {
  const sign = cents < 0 ? "−" : signed && cents > 0 ? "+" : "";
  const abs = Math.abs(cents);
  const show = digits ?? abs % 100 !== 0;
  const text = show ? (abs / 100).toFixed(2) : String(Math.round(abs / 100));
  const [whole, frac] = text.split(".");
  return `${sign}$${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${frac ? `.${frac}` : ""}`;
}

function stamp(ms: number) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Detroit",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(ms);
}

// Warn red is for what needs attention, here only spending over the month plan.
const ALERT = "var(--chart-negative)";
// On a first load, the rows wait this long at most for the Bills figure, so the screen arrives together.
// While no skeleton is up, the wait also stops short of the skeleton's delay, so a slow Bills read never
// turns a fast load into a skeleton.
const BILLS_GRACE_MS = 300;
const BILLS_MARGIN_MS = 20;

type Panel = "" | "flow" | "forecast" | "payoff" | "setaside";
type BillsDue = { monthlyCents: number; count: number; note: string };
type SetAsideRow = { availableCents: number; setAsideCents: number; stale: boolean; staleSince: string | null };

function dayLabel(iso: string) {
  return new Intl.DateTimeFormat("en-US", { timeZone: "America/Detroit", month: "short", day: "numeric" }).format(Date.parse(iso));
}

const NOTE_ALERT = { color: "var(--chart-negative)" };

/** One Overview row: a label and its figure, one quiet line under it, and a way in. */
function Row({
  label,
  value,
  note,
  alert = false,
  valueAlert = false,
  valueMuted = false,
  href,
  onOpen,
  open,
  name,
  late = false,
  children,
}: {
  label: string;
  value?: string;
  note?: ReactNode;
  alert?: boolean;
  valueAlert?: boolean;
  /** The figure is not live, so it reads quieter than a live one. */
  valueMuted?: boolean;
  href?: string;
  onOpen?: () => void;
  open?: boolean;
  name: string;
  /** The figure and note come from a second read, after the row: they fade in without moving. */
  late?: boolean;
  children?: ReactNode;
}) {
  const fade = late ? "reveal-soft" : "";
  const body = (
    <>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline justify-between gap-3">
          <span className="min-w-0 truncate text-body text-ink">{label}</span>
          {value ? (
            <span className={`shrink-0 text-body font-medium tabular-nums ${valueMuted ? "text-muted" : "text-ink"} ${fade}`} style={valueAlert ? NOTE_ALERT : undefined}>
              {value}
            </span>
          ) : null}
        </span>
        {note ? (
          <span className={`mt-0.5 block text-meta ${alert ? "" : "text-muted"} ${fade}`} style={alert ? NOTE_ALERT : undefined} data-row-note={alert ? "alert" : "plain"}>
            {note}
          </span>
        ) : null}
        {children}
      </span>
      <Icon name="chevron" size={16} className="shrink-0 text-inactive" />
    </>
  );
  const rowClass = `flex min-h-[64px] w-full items-center gap-3 py-3 text-left text-ink hover:text-ink focus:text-ink ${open ? "row-selected" : ""}`;
  return (
    <li className="border-b border-line" data-row={name}>
      {href ? (
        <Link href={href} className={rowClass}>
          {body}
        </Link>
      ) : (
        <button type="button" className={rowClass} aria-expanded={open} onClick={onOpen}>
          {body}
        </button>
      )}
    </li>
  );
}

export function FinanceOverview() {
  const production = useProductionNav();
  const search = useSearchParams();
  const skeletonOn = useSkeletons();
  const holdsOn = useSkeletonHolds();
  const hold = readSkeletonHold(search, holdsOn);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [phase, setPhase] = useState("idle");
  const [refreshing, setRefreshing] = useState(false);
  const [sectionHold, setSectionHold] = useState(false);
  const [range, setRange] = useState<Range>("YTD");
  // Read the clock override straight from the URL during render, so links never render without it.
  const asOf = search.get("asOf") || "";
  const [tone, setTone] = useState<Tone>("");
  const [updated, setUpdated] = useState("");
  const [wide, setWide] = useState(false);
  const [message, setMessage] = useState("");
  // The open panel lives in the URL (?panel=flow), like Spending and Accounts, so the iPhone back swipe closes it.
  const panelParam = search.get("panel");
  const panel: Panel = panelParam === "flow" || panelParam === "forecast" || panelParam === "payoff" || panelParam === "setaside" ? panelParam : "";
  const [bills, setBills] = useState<BillsDue | null>(null);
  // FQ: the check-in reads the bills list itself; the accounts' stale flags and the swipe-review count ride on the
  // overview answer (`checkin=1`, at most once a minute). Each is optional: a failed read just drops its item.
  const [billList, setBillList] = useState<unknown[] | null>(null);
  const [accountList, setAccountList] = useState<unknown[] | null>(null);
  const [reviewCount, setReviewCount] = useState<number | null>(null);
  const [checkinSettled, setCheckinSettled] = useState({ bills: false, extra: false });
  const checkinRead = useRef(0);
  // AC: the Available vs Set aside row is a second, optional read like Bills; the row shows no figure until it lands.
  const [setAside, setSetAside] = useState<SetAsideRow | null>(null);
  const setAsideRead = useRef(0);
  const lastPanel = useRef<Panel>("");
  // True when the Bills figure lands after the rows are already on screen (then it fades in on its own).
  const [billsLate, setBillsLate] = useState(false);
  const rowsShown = useRef(false);
  const overviewRef = useRef<Overview | null>(null);
  const bodyRef = useRef<Overview | null>(null);
  const gateRef = useRef<ReturnType<typeof createSkeletonGate> | null>(null);
  const billsRead = useRef<{ at: number; day: string } | null>(null);
  const billsFirst = useRef<Promise<void> | null>(null);
  const billsSeen = useRef(false);
  const graceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const gateStarted = useRef(0);
  const rangeRef = useRef<Range>("YTD");
  const asOfRef = useRef(asOf);
  const failures = useRef(0);
  const loadedAt = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const backTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  overviewRef.current = overview;
  rowsShown.current = Boolean(overview);
  rangeRef.current = range;
  asOfRef.current = asOf;

  const remember = useCallback((body: Overview) => {
    bodyRef.current = body;
    overviewRef.current = body;
    setUpdated(stamp(Date.now()));
    try {
      sessionStorage.setItem(CACHE, JSON.stringify(body));
    } catch {
      /* snapshot is best-effort */
    }
    const gate = gateRef.current;
    const painting = Boolean(skeletonOn && gate && (gate.phase() === "pending" || gate.phase() === "skeleton"));
    if (!painting) setOverview(body);
    if (skeletonOn && hold === "section") setSectionHold(true);
    if (skeletonOn && hold === "refresh") setRefreshing(true);
    else if (skeletonOn) setRefreshing(false);
    // Arrive together: on a first load, give the Bills figure a moment to land with the rows.
    if (painting) {
      const bills = billsFirst.current;
      const beforeSkeleton = SKELETON_DELAY_MS - BILLS_MARGIN_MS - (performance.now() - gateStarted.current);
      const wait = gate?.phase() === "pending" ? Math.min(BILLS_GRACE_MS, beforeSkeleton) : BILLS_GRACE_MS;
      if (!bills || wait <= 0) gate?.resolve();
      else {
        if (graceTimer.current) clearTimeout(graceTimer.current);
        const grace = new Promise((done) => {
          graceTimer.current = setTimeout(done, wait);
        });
        void Promise.race([bills, grace]).then(() => gate?.resolve());
      }
    }
  }, [skeletonOn, hold]);

  // Overview is always the current week. A `week` in the URL (old links, Caps, Spending) is ignored on purpose:
  // the rows say "this week", and the week row opens Spending's current week.
  const load = useCallback(
    async (nextRange = rangeRef.current) => {
      const params = new URLSearchParams();
      if (nextRange) params.set("range", nextRange);
      if (asOfRef.current) params.set("asOf", asOfRef.current);
      const withCheckin = Date.now() - checkinRead.current > 60_000;
      if (withCheckin) {
        params.set("checkin", "1");
        checkinRead.current = Date.now();
      }
      if (skeletonOn && (overviewRef.current || bodyRef.current) && hold !== "refresh") setRefreshing(true);
      let body: Overview;
      try {
        const response = await fetch(`/api/finance/overview?${params.toString()}`, { cache: "no-store" });
        if (!response.ok) throw new Error(String(response.status));
        body = (await response.json()) as Overview;
      } catch (error) {
        // Try the check-in's part again on the next refresh, and stop its skeleton: the items it feeds are just left out.
        if (withCheckin) checkinRead.current = 0;
        setCheckinSettled((was) => (was.extra ? was : { ...was, extra: true }));
        throw error;
      }
      if (body.checkin) {
        const { accounts, reviewCount: count } = body.checkin;
        if (Array.isArray(accounts)) setAccountList(accounts);
        if (Number.isInteger(count)) setReviewCount(count);
      }
      setCheckinSettled((was) => (was.extra ? was : { ...was, extra: true }));
      remember(body);
      failures.current = 0;
      loadedAt.current = Date.now();
      return body;
    },
    [remember],
  );

  // Bills is a second, optional read: on each visit, then on a refresh at most once a minute or when the day turns
  // (the API is rate limited). If it fails, the row still links to Bills; it just shows no figure.
  const loadBills = useCallback(async () => {
    // Record the attempt first, so a failing read is retried at most once a minute too.
    billsRead.current = { at: Date.now(), day: billsRead.current?.day || "" };
    try {
      const query = asOfRef.current ? `?asOf=${encodeURIComponent(asOfRef.current)}` : "";
      const response = await fetch(`/api/finance/bills${query}`, { cache: "no-store" });
      if (!response.ok) return;
      const body = (await response.json()) as { bills?: unknown[]; today?: string };
      billsRead.current = { at: billsRead.current.at, day: body.today || "" };
      setBillList(Array.isArray(body.bills) ? body.bills : []);
      // Only the first arrival decides: a background refresh must not replay the fade.
      if (!billsSeen.current) {
        billsSeen.current = true;
        setBillsLate(rowsShown.current);
      }
      setBills(billsRowSummary(body.bills || [], body.today || ""));
    } catch {
      /* keep the last figure */
    } finally {
      setCheckinSettled((was) => (was.bills ? was : { ...was, bills: true }));
    }
  }, []);


  const loadSetAside = useCallback(async () => {
    setAsideRead.current = Date.now();
    try {
      const query = asOfRef.current ? `?asOf=${encodeURIComponent(asOfRef.current)}` : "";
      const response = await fetch(`/api/finance/set-asides${query}`, { cache: "no-store" });
      if (!response.ok) return;
      const body = (await response.json()) as { totals?: SetAsideRow };
      const totals = body.totals;
      if (totals && Number.isInteger(totals.availableCents) && Number.isInteger(totals.setAsideCents)) {
        setSetAside({ availableCents: totals.availableCents, setAsideCents: totals.setAsideCents, stale: Boolean(totals.stale), staleSince: totals.staleSince || null });
      }
    } catch {
      /* keep the last figure */
    }
  }, []);

  const refresh = useCallback(async () => {
    if (!navigator.onLine) {
      setTone("offline");
      return;
    }
    if (!overviewRef.current) setTone("");
    else if (tone === "offline" || tone === "reconnecting") setTone("reconnecting");
    try {
      const body = await load(rangeRef.current);
      if (billsStale(billsRead.current, Date.now(), body.asOf)) void loadBills();
      if (Date.now() - setAsideRead.current > 60_000) void loadSetAside();
      if (tone === "offline" || tone === "reconnecting") {
        setTone("back");
        if (backTimer.current) clearTimeout(backTimer.current);
        backTimer.current = setTimeout(() => setTone(""), 3000);
      } else setTone("");
    } catch {
      failures.current += 1;
      setTone(overviewRef.current ? (failures.current > 1 ? "reconnecting" : "offline") : "");
      if (!overviewRef.current) {
        if (skeletonOn) gateRef.current?.fail();
        else setMessage("Finance is unavailable.");
      } else if (skeletonOn) setRefreshing(false);
    }
  }, [load, loadBills, loadSetAside, tone, skeletonOn]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const initialRange = RANGES.includes(params.get("range") as Range) ? (params.get("range") as Range) : "YTD";
    setRange(initialRange);
    rangeRef.current = initialRange;
    let hadCache = false;
    try {
      const cached = sessionStorage.getItem(CACHE);
      if (cached && hold !== "skel" && hold !== "error") {
        const parsed = JSON.parse(cached) as Overview;
        hadCache = true;
        bodyRef.current = parsed;
        overviewRef.current = parsed;
        setOverview(parsed);
      }
    } catch {
      /* ignore a bad snapshot */
    }
    let unsub = () => {};
    if (skeletonOn) {
      const gate = createSkeletonGate();
      gateRef.current = gate;
      unsub = gate.subscribe((snap: { phase: string }) => {
        setPhase(snap.phase);
        if (snap.phase === "ready" && bodyRef.current) setOverview(bodyRef.current);
      });
      if (hold === "skel") gate.force("skeleton");
      else if (hold === "error") gate.force("error");
      else {
        gateStarted.current = performance.now();
        gate.start({ cached: hadCache || hold === "refresh" || hold === "section" });
      }
      if (hadCache && hold !== "refresh") setRefreshing(true);
    }
    if (!navigator.onLine) setTone("offline");
    if (!(skeletonOn && (hold === "skel" || hold === "error"))) {
      billsFirst.current = loadBills();
      void loadSetAside();
      void load(initialRange).catch(() => {
        if (skeletonOn && hold !== "refresh") setRefreshing(false);
        if (!navigator.onLine) setTone("offline");
        else if (skeletonOn) gateRef.current?.fail();
        else setMessage("Finance is unavailable.");
      });
    }
    return () => {
      unsub();
      gateRef.current?.stop();
      if (graceTimer.current) clearTimeout(graceTimer.current);
    };
  }, [load, loadBills, loadSetAside, skeletonOn, hold]);

  // Closing the set-aside panel can leave new figures behind: read them again.
  useEffect(() => {
    if (lastPanel.current === "setaside" && panel !== "setaside") void loadSetAside();
    lastPanel.current = panel;
  }, [panel, loadSetAside]);

  // Same desktop test as Spending: a media query, so the layout follows width changes reliably.
  useEffect(() => {
    const media = window.matchMedia("(min-width: 1024px)");
    const apply = () => setWide(media.matches);
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, []);

  useEffect(() => {
    const poll = () => {
      if (timer.current) clearTimeout(timer.current);
      const wait = document.visibilityState === "hidden" ? 60_000 : failures.current ? Math.min(30_000, 1000 * 2 ** failures.current) : 15_000;
      timer.current = setTimeout(async () => {
        if (document.visibilityState !== "hidden") await refresh();
        poll();
      }, wait);
    };
    // Focus and visibility often fire together right after a load; skip a refresh that would repeat it.
    const fresh = () => Date.now() - loadedAt.current < 5000;
    const onFocus = () => {
      if (!fresh()) void refresh();
    };
    const onOffline = () => setTone("offline");
    const onOnline = () => void refresh();
    const onVisible = () => {
      if (document.visibilityState === "visible" && !fresh()) void refresh();
    };
    window.addEventListener("focus", onFocus);
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisible);
    poll();
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisible);
      if (timer.current) clearTimeout(timer.current);
      if (backTimer.current) clearTimeout(backTimer.current);
    };
  }, [refresh]);

  function retry() {
    setMessage("");
    const gate = gateRef.current;
    gateStarted.current = performance.now();
    gate?.start();
    setPhase("pending");
    billsFirst.current = loadBills();
    void load(rangeRef.current).catch(() => {
      if (!navigator.onLine) setTone("offline");
      else gateRef.current?.fail();
    });
  }

  function setPanel(next: Panel) {
    if (next === panel) return;
    const params = new URLSearchParams(window.location.search);
    if (next) params.set("panel", next);
    else params.delete("panel");
    const query = params.toString();
    // A shallow history entry (Next keeps useSearchParams in sync), the way the range already uses replaceState:
    // no server round trip, so it opens at once and still works offline.
    window.history.pushState(null, "", query ? `/finance?${query}` : "/finance");
  }

  function chooseRange(next: Range) {
    if (offline) return;
    setRange(next);
    rangeRef.current = next;
    const params = new URLSearchParams(window.location.search);
    params.set("range", next);
    window.history.replaceState(null, "", `/finance?${params.toString()}`);
    void load(next).catch(() => setMessage("Finance is unavailable."));
  }

  const offline = tone === "offline" || tone === "reconnecting";
  const clock = asOf ? `asOf=${encodeURIComponent(asOf)}` : "";
  const withClock = (path: string) => (clock ? `${path}${path.includes("?") ? "&" : "?"}${clock}` : path);
  const weekQuery = new URLSearchParams();
  if (overview) weekQuery.set("week", overview.weekStart);
  if (asOf) weekQuery.set("asOf", asOf);

  const planOn = overview ? showMonthBudget(production, overview.month) : false;
  const cashFlow = overview?.flow ? monthCashFlow(overview.flow) : null;
  // Income, spent and net share one format, so the three always add up as shown.
  const flowCents = cashFlow ? anyCents(cashFlow.incomeCents, cashFlow.spentCents, cashFlow.netCents) : false;
  const week = overview ? weekCapsSummary(overview.caps) : null;
  const txnCount = overview ? overview.recent.length : 0;
  const openPanel = panel && overview ? panel : "";

  const hrefFor = (key: HeadlineCard["key"]) => {
    if (key === "spent") return withClock("/finance/spending?period=month");
    if (key === "income") return undefined;
    return withClock("/finance/accounts");
  };

  const panelBody =
    openPanel === "flow" && overview?.flow ? (
      <div className="px-5 py-5" data-panel="flow">
        <IncomeSpent flow={overview.flow} />
      </div>
    ) : null;

  const panelNode = (panelWide: boolean) =>
    openPanel === "forecast" ? (
      <ForecastPanel wide={panelWide} asOf={asOf} onClose={() => setPanel("")} />
    ) : openPanel === "setaside" ? (
      <SetAsidePanel wide={panelWide} asOf={asOf} onClose={() => setPanel("")} />
    ) : openPanel === "payoff" ? (
      <PayoffPanel wide={panelWide} asOf={asOf} onClose={() => setPanel("")} />
    ) : panelBody ? (
      <OverlayPanel wide={panelWide} title="Income and spending" onClose={() => setPanel("")}>
        {panelBody}
      </OverlayPanel>
    ) : null;

  return (
    <main className="finance-type relative mx-auto w-full max-w-[1080px] text-ink" data-ready={overview ? "true" : "false"} data-layout="calm">
      <div className="pointer-events-none absolute inset-x-0 top-0 z-20">
        {tone === "offline" && updated ? (
          <p role="status" data-offline="true" data-link="offline" className="pointer-events-none mx-4 mt-3 rounded-2xl border border-line bg-surface px-3.5 py-3 text-body font-medium text-ink">
            Offline
            <span className="mt-0.5 block text-meta font-normal text-muted">Last updated {updated}</span>
            <span className="block text-meta font-normal text-muted">America/Detroit</span>
          </p>
        ) : null}
        {tone === "reconnecting" ? (
          <p role="status" data-offline="true" data-link="reconnecting" className="pointer-events-none mx-4 mt-3 rounded-2xl border border-[color-mix(in_srgb,var(--warn)_35%,transparent)] bg-[color-mix(in_srgb,var(--warn)_14%,var(--surface))] px-3.5 py-3 text-body font-medium text-ink">
            Reconnecting…
          </p>
        ) : null}
        {tone === "back" ? (
          <p role="status" data-link="back" className="pointer-events-none mx-4 mt-3 flex items-center justify-between gap-3 rounded-2xl border border-line bg-surface px-3.5 py-3 text-body font-medium text-ink">
            <span>Back online</span>
            <button type="button" className="pointer-events-auto min-h-11 px-2 text-meta font-medium text-muted" onClick={() => setTone("")}>
              Dismiss
            </button>
          </p>
        ) : null}
      </div>
      <div className="relative">
        <header className="flex items-center justify-between px-5 pb-1 pt-2 lg:max-w-[600px]">
          <p className="text-meta text-muted"><Wordmark /></p>
          <SettingsLink />
        </header>
        {skeletonOn && refreshing && overview ? <RefreshBar /> : null}
      </div>
      <div className="px-5">
        <h1 className="text-title font-medium">Finance</h1>
      </div>
      <div className="mt-3">
        <FinanceTabs />
      </div>
      {!skeletonOn && !overview ? <p className="px-5 py-8 text-body text-muted">{message || "Loading finance…"}</p> : null}
      {skeletonOn && phase === "skeleton" && !overview ? <OverviewSkeleton /> : null}
      {skeletonOn && phase === "error" && !overview ? <LoadError onRetry={retry} /> : null}
      {overview ? (
        <div className={wide && openPanel ? "flex min-w-0 items-start gap-6" : ""}>
          <div className="reveal min-w-0 flex-1 px-5 pb-10 lg:max-w-[600px]" data-reveal="overview">
            <FinanceCheckin
              today={overview.asOf}
              month={overview.month}
              planOn={planOn}
              caps={overview.caps}
              bills={billList}
              accounts={accountList}
              reviewCount={reviewCount}
              ready={checkinSettled.bills && checkinSettled.extra}
              withClock={withClock}
            />
            {overview.metrics ? (
              <>
                <HeadlineCarousel
                  headline={overview.metrics}
                  range={range}
                  production={production}
                  offline={offline}
                  onRange={chooseRange}
                  hrefFor={hrefFor}
                  onOpenFlow={() => setPanel("flow")}
                  onOpenPayoff={() => setPanel("payoff")}
                />
                {overview.metrics.excludedGroups ? (
                  <p className="mt-2 text-meta text-muted" data-excluded-note={overview.metrics.excludedGroups}>
                    Not counting {overview.metrics.excludedGroups} hidden {overview.metrics.excludedGroups === 1 ? "group" : "groups"} of accounts
                  </p>
                ) : null}
              </>
            ) : (
              <section className="pt-7" data-headline="netWorth">
                <span className="block text-meta text-muted">Net worth</span>
                <span className="mt-2 block font-normal leading-none tabular-nums text-ink" data-value={overview.netWorthCents}>
                  <span className="text-ui-40 tracking-tight">{dollars(overview.netWorthCents)}</span>
                  <span className="text-section text-muted">.{centsPart(overview.netWorthCents)}</span>
                </span>
              </section>
            )}
            {sectionHold ? (
              <MonthSkeleton />
            ) : (
              <>
              <h2 className="mt-8 text-meta font-medium text-muted" data-overview-section="month">This month</h2>
              <ul className="mt-1 border-t border-line" aria-label="This month at a glance">
                <Row
                  name="month"
                  label="Spent this month"
                  value={money(overview.month.spentCents, false)}
                  note={
                    planOn && overview.month.planCents != null
                      ? `${overview.month.percent}% of ${money(overview.month.planCents, false)} plan · day ${overview.month.day} of ${overview.month.days}`
                      : `Day ${overview.month.day} of ${overview.month.days}`
                  }
                  href={withClock("/finance/spending?period=month")}
                >
                  {planOn && overview.month.percent != null ? (
                    <span className="relative mt-2 block h-1 rounded-full bg-line" data-month-bar={overview.month.percent}>
                      <span
                        className="block h-full rounded-full"
                        style={{ width: `${Math.max(0, Math.min(100, overview.month.percent))}%`, background: overview.month.percent > 100 ? ALERT : "var(--brand)" }}
                      />
                      <span className="absolute -top-1 h-3 w-px bg-ink" style={{ left: `${Math.min(100, Math.round((overview.month.day / overview.month.days) * 100))}%` }} />
                    </span>
                  ) : null}
                </Row>
                {cashFlow ? (
                  <Row
                    name="flow"
                    label="Income − spending"
                    value={money(cashFlow.netCents, flowCents, true)}
                    valueAlert={cashFlow.netCents < 0}
                    note={`${money(cashFlow.incomeCents, flowCents)} in · ${money(cashFlow.spentCents, flowCents)} spent`}
                    onOpen={() => setPanel("flow")}
                    open={openPanel === "flow"}
                  />
                ) : null}
                {week ? (
                  <Row
                    name="week"
                    label={overview.label}
                    value={week.capCents ? `${money(week.spentCents)} of ${money(week.capCents)}` : `${money(week.totalCents)} spent`}
                    note={weekCapsNote(week, overview.daysLeft)}
                    alert={week.over.length > 0}
                    href={withClock("/finance/spending?period=week")}
                  />
                ) : null}
                <Row
                  name="transactions"
                  label="Transactions"
                  note={overview.empty ? "None this week" : `${txnCount} this week`}
                  href={`/finance/transactions${weekQuery.toString() ? `?${weekQuery.toString()}` : ""}`}
                />
              </ul>
              <h2 className="mt-8 text-meta font-medium text-muted" data-overview-section="ahead">Ahead</h2>
              <ul className="mt-1 border-t border-line" aria-label="What is ahead">
                <Row
                  name="bills"
                  late={billsLate}
                  label="Bills"
                  value={bills && bills.count ? money(bills.monthlyCents) : undefined}
                  note={bills ? bills.note : undefined}
                  href={withClock("/finance/bills")}
                />
                <Row
                  name="forecast"
                  label="Next 30 days"
                  note="Cash and upcoming bills"
                  onOpen={() => setPanel("forecast")}
                  open={openPanel === "forecast"}
                />
                <Row
                  name="setaside"
                  label="Available to spend"
                  value={setAside ? money(setAside.availableCents) : undefined}
                  valueAlert={Boolean(setAside && setAside.availableCents < 0)}
                  valueMuted={Boolean(setAside?.stale)}
                  note={
                    setAside
                      ? `${setAside.stale ? `Not live${setAside.staleSince ? `, as of ${dayLabel(setAside.staleSince)}` : ""} · ` : ""}Set aside ${money(setAside.setAsideCents)}`
                      : "Cash minus what is set aside"
                  }
                  late
                  onOpen={() => setPanel("setaside")}
                  open={openPanel === "setaside"}
                />
              </ul>
              </>
            )}
          </div>
          {wide ? panelNode(true) : null}
        </div>
      ) : null}
      {!wide ? panelNode(false) : null}
    </main>
  );
}
