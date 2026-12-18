import type { CSSProperties, ReactNode } from "react";

const LINE = { 10: 10, 12: 12, 13: 13, 17: 17, 24: 24 } as const;
type LineHeight = keyof typeof LINE;

function bone(style: CSSProperties, className = "") {
  return <span aria-hidden="true" className={`skeleton-bone ${className}`.trim()} style={style} />;
}

export function Block({ width = "100%", height = 16, radius = 8, className = "" }: { width?: number | string; height?: number | string; radius?: number; className?: string }) {
  return bone({ width, height, borderRadius: radius }, className);
}

export function TextLine({ height = 13, width = "40%", className = "" }: { height?: LineHeight; width?: number | string; className?: string }) {
  return bone({ width, height: LINE[height], borderRadius: 6 }, className);
}

export function Circle({ size = 40, className = "" }: { size?: number; className?: string }) {
  return bone({ width: size, height: size, borderRadius: 999 }, `shrink-0 ${className}`.trim());
}

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`rounded-[20px] border border-line bg-surface shadow-raised ${className}`.trim()}>{children}</div>;
}

/** A bone inside a box as tall as one line of text at that size, so a skeleton row is as tall as the real row. */
function Line({ size, children, className = "" }: { size: "meta" | "body" | "section"; children: ReactNode; className?: string }) {
  const box = size === "meta" ? "h-[1.21875rem]" : size === "body" ? "h-[1.40625rem]" : "h-[1.59375rem]";
  return <span className={`flex items-center justify-between gap-3 ${box} ${className}`.trim()}>{children}</span>;
}

export function RefreshBar() {
  return (
    <span className="refresh-bar" data-refresh="true" role="progressbar" aria-label="Refreshing">
      <span />
    </span>
  );
}

export function LoadError({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="reveal px-5 py-16 text-center" data-state="error">
      <p className="text-body">Couldn't load.</p>
      <button type="button" onClick={onRetry} className="mx-auto mt-6 flex h-11 w-full max-w-[280px] items-center justify-center rounded-2xl bg-brand text-body font-medium text-on-brand">
        Retry
      </button>
    </div>
  );
}

/** FQ: the check-in's to-do rows (icon tile, title and why line, action) while their reads land. */
export function CheckinItemsSkeleton({ rows = 2 }: { rows?: number }) {
  return (
    <ul aria-hidden="true" data-skeleton-checkin={rows}>
      {Array.from({ length: rows }, (_, index) => (
        <li key={index} className={`flex min-h-[56px] items-center gap-3 py-2.5 ${index ? "border-t border-line" : ""}`}>
          <Block height={36} width={36} radius={12} className="shrink-0" />
          <span className="min-w-0 flex-1">
            <Line size="body">
              <TextLine height={13} width="55%" />
            </Line>
            <Line size="meta" className="mt-0.5">
              <TextLine height={10} width="70%" />
            </Line>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** FQ: the check-in card: heading, the month sentence, the pace bar, then its rows. */
function CheckinSkeleton() {
  return (
    <Card className="mt-4 px-4 pb-2 pt-4">
      <div data-skeleton-card="checkin">
        <Line size="meta">
          <TextLine height={12} width={110} />
        </Line>
        <Line size="body" className="mt-1.5">
          <TextLine height={13} width="90%" />
        </Line>
        <Line size="body">
          <TextLine height={13} width="60%" />
        </Line>
        <Block height={6} radius={3} className="mt-3 block" />
        <div className="mt-3 border-t border-line">
          <CheckinItemsSkeleton />
        </div>
      </div>
    </Card>
  );
}

/** Overview's calm layout: the check-in, the headline card, then the rows (label and figure, one muted line, chevron). */
export function OverviewSkeleton() {
  return (
    <div data-skeleton="overview" aria-busy="true" className="px-5 pb-10 lg:max-w-[600px]">
      <CheckinSkeleton />
      {/* One headline card: label, number, change line, chart, then the dots and the period pills. */}
      <div className="pt-5" data-skeleton-card="headline">
        <Line size="meta">
          <TextLine height={12} width={72} />
        </Line>
        <Block height={40} width={220} className="mt-2 block" />
        <Line size="body" className="mt-2">
          <TextLine height={13} width={140} />
        </Line>
        <Block height={160} radius={12} className="mt-4 block lg:hidden" />
        <Block height={200} radius={12} className="mt-4 hidden lg:block" />
        <div className="mt-1.5 flex justify-between">
          <TextLine height={10} width={40} />
          <TextLine height={10} width={40} />
        </div>
        <Block height={44} radius={22} className="mt-3 block" />
        <div className="mt-1 flex h-11 items-center justify-center gap-[26px]">
          {Array.from({ length: 5 }, (_, index) => (
            <Block key={index} height={6} width={6} radius={3} />
          ))}
        </div>
      </div>
      <Line size="meta" className="mt-8">
        <TextLine height={10} width={72} />
      </Line>
      {[4, 3].map((rows, group) => (
        <div key={group}>
          {group ? (
            <Line size="meta" className="mt-8">
              <TextLine height={10} width={48} />
            </Line>
          ) : null}
          <ul className="mt-1 border-t border-line" data-skeleton-rows={rows}>
            {Array.from({ length: rows }, (_, index) => (
              <li key={index} className="flex min-h-[64px] items-center gap-3 border-b border-line py-3">
                <span className="min-w-0 flex-1">
                  <Line size="body">
                    <TextLine height={13} width="42%" />
                    {group === 0 && index === 3 ? null : <TextLine height={13} width={72} />}
                  </Line>
                  <Line size="meta" className="mt-0.5">
                    <TextLine height={10} width="30%" />
                  </Line>
                </span>
                <span aria-hidden="true" className="h-4 w-4 shrink-0" />
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

/** One bucket row: name and figure, the thin bar, and a muted line. */
function BreakdownBone() {
  return (
    <div className="flex min-h-[64px] items-center gap-3 border-b border-line py-3">
      <span className="min-w-0 flex-1">
        <Line size="body">
          <TextLine height={13} width="42%" />
          <TextLine height={13} width={88} />
        </Line>
        <span className="mt-2 block h-1 overflow-hidden rounded-full">
          <span className="skeleton-bone block h-full w-full rounded-full" />
        </span>
        <Line size="meta" className="mt-1.5">
          <TextLine height={10} width={96} />
        </Line>
      </span>
      <span aria-hidden="true" className="h-4 w-4 shrink-0" />
    </div>
  );
}

/** One transaction row: mark, payee over a muted line, and the amount. */
function TxnBone() {
  return (
    <div className="flex min-h-11 items-center gap-3 border-b border-line py-2.5">
      <Circle size={40} />
      <span className="min-w-0 flex-1">
        <Line size="body">
          <TextLine height={13} width="48%" />
        </Line>
        <Line size="meta">
          <TextLine height={10} width="34%" />
        </Line>
      </span>
      <TextLine height={13} width={56} />
    </div>
  );
}

/** Spending's calm layout: the headline (label, big figure, thin bar, muted line), then bucket rows, then the quiet list. */
export function SpendingSkeleton({ period = "month" }: { period?: string }) {
  return (
    <div data-skeleton="spending" data-period={period} aria-busy="true" className="px-5 pb-8">
      {period === "week" ? (
        <div className="-mx-3 mt-3 flex items-center justify-between gap-2">
          <span aria-hidden="true" className="h-11 w-11 shrink-0" />
          <span className="flex flex-col items-center">
            <Line size="body" className="justify-center">
              <TextLine height={13} width={96} />
            </Line>
            <Line size="meta" className="justify-center">
              <TextLine height={10} width={64} />
            </Line>
          </span>
          <span aria-hidden="true" className="h-11 w-11 shrink-0" />
        </div>
      ) : null}
      <div className={period === "week" ? "pt-3" : "pt-6"} data-skeleton-card="headline">
        <Line size="meta">
          <TextLine height={12} width={period === "week" ? 120 : 160} />
        </Line>
        <Block height={40} width={200} className="mt-2 block" />
        <Block height={4} radius={2} className="mt-3 block" />
        <Line size="meta" className="mt-2">
          <TextLine height={10} width={200} />
        </Line>
      </div>
      <ul className="mt-5 border-t border-line" data-skeleton-rows="4">
        <li><BreakdownBone /></li>
        <li><BreakdownBone /></li>
        <li><BreakdownBone /></li>
        <li><BreakdownBone /></li>
      </ul>
      {period === "week" ? null : (
        <>
          <Line size="meta" className="mt-8">
            <TextLine height={12} width={88} />
          </Line>
          <div className="mt-1 border-t border-line">
            <TxnBone />
            <TxnBone />
            <TxnBone />
            <TxnBone />
          </div>
        </>
      )}
    </div>
  );
}

export function MonthSkeleton() {
  return (
    <div className="mt-6" data-skeleton="month">
      <Card className="p-4">
        <div className="flex items-center justify-between">
          <TextLine height={13} width={120} />
          <TextLine height={12} width={72} />
        </div>
        <TextLine height={24} width={96} className="mt-3" />
        <TextLine height={12} width={180} className="mt-3" />
        <Block height={10} radius={999} className="mt-4" />
      </Card>
    </div>
  );
}

export function HomeSkeleton() {
  return (
    <div data-skeleton="home" aria-busy="true" className="px-4 pb-8 pt-2">
      <div className="flex items-start justify-between px-1">
        <span className="flex flex-col gap-2">
          <TextLine height={12} width={120} />
          <TextLine height={24} width={168} />
        </span>
        <Circle size={40} />
      </div>
      <Card className="mt-4 p-4">
        <div className="flex items-center justify-between">
          <TextLine height={13} width={72} />
          <TextLine height={12} width={24} />
        </div>
        <div className="mt-3 flex gap-3">
          <Block width={72} height={64} />
          <Block width={72} height={64} />
          <Block width={72} height={64} />
        </div>
        <div className="mt-4 flex items-center gap-3">
          <Circle size={28} />
          <TextLine height={13} width="46%" />
          <TextLine height={13} width={48} />
        </div>
        <Block height={40} radius={12} className="mt-3" />
      </Card>
      <Card className="mt-3 p-4">
        <TextLine height={13} width={88} />
        <TextLine height={17} width="55%" className="mt-3" />
        <TextLine height={12} width="40%" className="mt-2" />
        <Block height={10} radius={999} className="mt-4" />
      </Card>
      <Card className="mt-3 p-4">
        <TextLine height={13} width={64} />
        <div className="mt-3 flex gap-4">
          <Block width={64} height={56} />
          <Block width={64} height={56} />
          <Block width={64} height={56} />
        </div>
      </Card>
    </div>
  );
}

/** One bill row: the name and amount over its muted line, and the chevron's space. */
function BillBone() {
  return (
    <li className="border-b border-line">
      <span className="flex min-h-[64px] min-w-0 items-center gap-3 py-3">
        <span className="min-w-0 flex-1">
          <Line size="body">
            <TextLine height={13} width="48%" />
            <TextLine height={13} width={64} />
          </Line>
          <Line size="meta" className="mt-0.5">
            <TextLine height={10} width="56%" />
          </Line>
        </span>
        <span aria-hidden="true" className="h-4 w-4 shrink-0" />
      </span>
    </li>
  );
}

/** Bills' calm layout: the monthly headline and its next-autopay line, then groups with a label and subtotal over rows. */
export function BillsSkeleton() {
  return (
    <div data-skeleton="bills" aria-busy="true" className="px-5 pb-10">
      <div className="pt-6" data-skeleton-card="headline">
        <Line size="meta">
          <TextLine height={12} width={96} />
        </Line>
        <Block height={40} width={160} className="mt-2 block" />
        <Line size="meta" className="mt-2">
          <TextLine height={10} width={240} />
        </Line>
      </div>
      {[1, 2, 1].map((rows, group) => (
        <div key={group} className="mt-7">
          <Line size="meta">
            <TextLine height={10} width={88} />
            <TextLine height={10} width={64} />
          </Line>
          <ul className="mt-1 border-t border-line">
            {Array.from({ length: rows }, (_, index) => (
              <BillBone key={index} />
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

export function JobsSkeleton() {
  return (
    <div data-skeleton="jobs" aria-busy="true" className="px-4 pt-4">
      <div className="grid grid-cols-3 gap-2.5">
        {[0, 1, 2].map((item) => (
          <Card key={item} className="p-3">
            <TextLine height={12} width="70%" />
            <TextLine height={24} width="50%" className="mt-2" />
          </Card>
        ))}
      </div>
      <div className="mt-4 space-y-2.5">
        {[0, 1, 2, 3].map((item) => (
          <Card key={item} className="flex min-h-[52px] items-center gap-3 p-3">
            <Circle size={40} />
            <span className="flex min-w-0 flex-1 flex-col gap-1.5">
              <TextLine height={13} width="60%" />
              <TextLine height={10} width="40%" />
            </span>
            <TextLine height={13} width={48} />
          </Card>
        ))}
      </div>
    </div>
  );
}

export function JournalSkeleton() {
  return (
    <div data-skeleton="journal" aria-busy="true" className="px-4 pt-4">
      <Card className="p-4">
        <div className="flex items-start justify-between">
          <TextLine height={24} width={80} />
          <TextLine height={13} width={72} />
        </div>
        <div className="mt-4 flex justify-between">
          {Array.from({ length: 7 }, (_, index) => (
            <Circle key={index} size={32} />
          ))}
        </div>
      </Card>
      {[0, 1, 2].map((item) => (
        <Card key={item} className="mt-3 p-4">
          <TextLine height={13} width="40%" />
          <TextLine height={13} width="90%" className="mt-3" />
          <TextLine height={13} width="75%" className="mt-2" />
        </Card>
      ))}
    </div>
  );
}

/** A task card: the round check, the title with its status chip, and one muted line. */
export function TasksSkeleton() {
  return (
    <div data-skeleton="tasks" aria-busy="true" className="mt-4 space-y-3 px-4">
      {[0, 1, 2, 3].map((item) => (
        <Card key={item} className="flex items-start gap-1 p-2">
          <span className="grid h-11 w-11 shrink-0 place-items-center">
            <Circle size={24} />
          </span>
          <span className="min-w-0 flex-1 py-2 pr-2">
            <span className="flex items-start justify-between gap-3">
              <Line size="body" className="min-w-0 flex-1">
                <TextLine height={13} width={item % 2 ? "58%" : "72%"} />
              </Line>
              <Block width={56} height={27} radius={999} className="shrink-0" />
            </span>
            <Line size="meta" className="mt-1">
              <TextLine height={10} width="36%" />
            </Line>
          </span>
        </Card>
      ))}
    </div>
  );
}

/** Grocery sections: a heading with its count, then item cards with the round check, the name, and one muted line. */
export function GrocerySkeleton() {
  return (
    <div data-skeleton="grocery" aria-busy="true">
      {[0, 1].map((section) => (
        <div key={section}>
          <Line size="section" className="mt-4 px-5">
            <TextLine height={17} width={88} />
            <TextLine height={12} width={12} />
          </Line>
          <div className="mt-2 space-y-2 px-4">
            {[0, 1].map((item) => (
              <Card key={item} className="flex items-center">
                <span className="grid h-11 w-11 shrink-0 place-items-center">
                  <Circle size={24} />
                </span>
                <span className="min-w-0 flex-1 py-3.5 pr-3.5">
                  <Line size="body">
                    <TextLine height={13} width={item ? "40%" : "55%"} />
                  </Line>
                  <Line size="meta" className="mt-1">
                    <TextLine height={10} width="24%" />
                  </Line>
                </span>
              </Card>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/** The monthly total, then goal cards: the ring, the name, a muted line, and saved of target. */
/** One goal row: name and saved of target, the thin progress line, a muted line, and room for the chevron. */
function GoalBone() {
  return (
    <li className="border-b border-line">
      <span className="flex min-h-[72px] min-w-0 items-center gap-3 py-3">
        <span className="min-w-0 flex-1">
          <Line size="body">
            <TextLine height={13} width="40%" />
            <TextLine height={13} width={120} />
          </Line>
          <span className="mt-2 block h-1 rounded-full bg-line" />
          <Line size="meta" className="mt-1.5">
            <TextLine height={10} width="52%" />
          </Line>
        </span>
        <span aria-hidden="true" className="h-4 w-4 shrink-0" />
      </span>
    </li>
  );
}

/** Goals' calm layout: the monthly headline and its saved-of-target line, then one list of goal rows. */
export function GoalsSkeleton() {
  return (
    <div data-skeleton="goals" aria-busy="true" className="px-5 pb-10">
      <div className="pt-6" data-skeleton-card="headline">
        <Line size="meta">
          <TextLine height={12} width={96} />
        </Line>
        <Block height={40} width={160} className="mt-2 block" />
        <Line size="meta" className="mt-2">
          <TextLine height={10} width={220} />
        </Line>
      </div>
      <ul className="mt-6 border-t border-line">
        {[0, 1, 2, 3].map((index) => (
          <GoalBone key={index} />
        ))}
      </ul>
    </div>
  );
}

/** One account row: name and balance, a muted line, and room for the chevron. */
function AccountBone() {
  return (
    <li className="flex min-h-[64px] items-center gap-3 border-b border-line py-3">
      <span className="min-w-0 flex-1">
        <Line size="body">
          <TextLine height={13} width="48%" />
          <TextLine height={13} width={80} />
        </Line>
        <Line size="meta" className="mt-0.5">
          <TextLine height={10} width="40%" />
        </Line>
      </span>
      <span aria-hidden="true" className="h-4 w-4 shrink-0" />
    </li>
  );
}

/** A muted group label with its subtotal, over its rows. */
function AccountGroupBone({ rows }: { rows: number }) {
  return (
    <>
      <Line size="meta" className="mt-5">
        <TextLine height={10} width={64} />
        <TextLine height={10} width={64} />
      </Line>
      <ul className="mt-1 border-t border-line">
        {Array.from({ length: rows }, (_, index) => (
          <AccountBone key={index} />
        ))}
      </ul>
    </>
  );
}

/** Accounts' calm layout: the net worth headline and its assets − debt line, then a side heading over its groups of rows. */
export function AccountsSkeleton() {
  return (
    <div data-skeleton="accounts" aria-busy="true" className="px-5 pb-10">
      <div className="pt-6" data-skeleton-card="headline">
        <Line size="meta">
          <TextLine height={12} width={72} />
        </Line>
        <Block height={40} width={220} className="mt-2 block" />
        <Line size="meta" className="mt-2">
          <TextLine height={10} width={200} />
        </Line>
      </div>
      <Line size="section" className="mt-8">
        <TextLine height={17} width={64} />
        <TextLine height={17} width={96} />
      </Line>
      <AccountGroupBone rows={1} />
      <AccountGroupBone rows={2} />
    </div>
  );
}

/** One transaction row: the name and amount, one muted line, and room for the chevron. */
function TransactionBone() {
  return (
    <li className="border-b border-line">
      <span className="flex min-h-[60px] min-w-0 items-center gap-3 py-2.5">
        <span className="min-w-0 flex-1">
          <Line size="body">
            <TextLine height={13} width="44%" />
            <TextLine height={13} width={64} />
          </Line>
          <Line size="meta" className="mt-0.5">
            <TextLine height={10} width="30%" />
          </Line>
        </span>
        <span aria-hidden="true" className="h-4 w-4 shrink-0" />
      </span>
    </li>
  );
}

/** Transactions' calm layout: the week, the spent headline and its line, then rows grouped by day. */
export function TransactionsSkeleton() {
  return (
    <div data-skeleton="transactions" aria-busy="true" className="px-5 pb-10">
      <div className="mt-3 flex h-11 items-center justify-center">
        <TextLine height={13} width={150} />
      </div>
      <div className="pt-3" data-skeleton-card="headline">
        <Line size="meta">
          <TextLine height={12} width={96} />
        </Line>
        <Block height={40} width={150} className="mt-2 block" />
        <Line size="meta" className="mt-2">
          <TextLine height={10} width={200} />
        </Line>
      </div>
      {[3, 2].map((rows, group) => (
        <div key={group} className="mt-6">
          <Line size="meta">
            <TextLine height={10} width={88} />
          </Line>
          <ul className="mt-1 border-t border-line">
            {Array.from({ length: rows }, (_, index) => (
              <TransactionBone key={index} />
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
