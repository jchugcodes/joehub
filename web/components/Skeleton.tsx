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

/** Overview's calm layout: the net worth headline, then the five rows (label and figure, one muted line, chevron). */
export function OverviewSkeleton() {
  return (
    <div data-skeleton="overview" aria-busy="true" className="px-5 pb-10 lg:max-w-[600px]">
      {/* One headline card: label, number, change line, chart, then the dots and the period pills. */}
      <div className="pt-7" data-skeleton-card="headline">
        <Line size="meta">
          <TextLine height={12} width={72} />
        </Line>
        <Block height={40} width={220} className="mt-2 block" />
        <Line size="body" className="mt-2">
          <TextLine height={13} width={140} />
        </Line>
        <Block height={148} radius={12} className="mt-2 block" />
        <div className="mt-2 flex h-11 items-center justify-center gap-[38px]">
          {Array.from({ length: 5 }, (_, index) => (
            <Block key={index} height={6} width={6} radius={3} />
          ))}
        </div>
        <Block height={44} radius={22} className="mt-1 block" />
      </div>
      <ul className="mt-8 border-t border-line" data-skeleton-rows="5">
        {Array.from({ length: 5 }, (_, index) => (
          <li key={index} className="flex min-h-[64px] items-center gap-3 border-b border-line py-3">
            <span className="min-w-0 flex-1">
              <Line size="body">
                <TextLine height={13} width="42%" />
                {index < 4 ? <TextLine height={13} width={72} /> : null}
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
  );
}

/** One bucket row: mark, name and figure, a muted line, and the thin bar. */
function BreakdownBone() {
  return (
    <div className="flex min-h-11 items-center gap-3 px-1 py-3">
      <Circle size={40} />
      <span className="min-w-0 flex-1">
        <Line size="body">
          <TextLine height={13} width="42%" />
          <TextLine height={13} width={56} />
        </Line>
        <Line size="meta" className="mt-0.5 justify-end">
          <TextLine height={10} width={96} />
        </Line>
        <span className="mt-2 block h-1.5 overflow-hidden rounded-full">
          <span className="skeleton-bone block h-full w-full rounded-full" />
        </span>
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

/** Spending in its period: the month total and transactions, or the week with its arrows. */
export function SpendingSkeleton({ period = "month" }: { period?: string }) {
  return (
    <div data-skeleton="spending" data-period={period} aria-busy="true" className="pb-8">
      {period === "week" ? (
        <div className="mt-3">
          <div className="flex items-center justify-between gap-2 px-2">
            <span aria-hidden="true" className="h-11 w-11 shrink-0" />
            <Line size="section" className="justify-center">
              <TextLine height={17} width={132} />
            </Line>
            <span aria-hidden="true" className="h-11 w-11 shrink-0" />
          </div>
          <span className="mt-1 flex h-9 items-center px-5">
            <TextLine height={24} width={168} />
          </span>
        </div>
      ) : (
        <div className="mx-5 mt-5 rounded-[22px] border border-line px-4 py-4">
          <Line size="meta">
            <TextLine height={12} width={112} />
            <TextLine height={12} width={64} />
          </Line>
          <span className="mt-1 flex h-9 items-center">
            <TextLine height={24} width={96} />
          </span>
        </div>
      )}
      <ul className="mt-4 px-4">
        <li><BreakdownBone /></li>
        <li><BreakdownBone /></li>
        <li><BreakdownBone /></li>
        <li><BreakdownBone /></li>
      </ul>
      {period === "week" ? null : (
        <>
          <div className="mt-2 flex h-11 items-end gap-4 overflow-hidden px-5">
            <TextLine height={13} width={32} className="mb-3" />
            <TextLine height={13} width={84} className="mb-3" />
            <TextLine height={13} width={72} className="mb-3" />
          </div>
          <Line size="section" className="mt-4 px-5">
            <TextLine height={17} width={120} />
          </Line>
          <div className="px-5">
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

/** One bill row: the mark, the name over its due line, and the amount over the Paid switch. */
function BillBone({ first = false }: { first?: boolean }) {
  return (
    <>
      {first ? null : <span aria-hidden="true" className="mx-4 block h-px bg-tab-line" />}
      <div className="flex min-h-16 items-center gap-3 px-4 py-2.5">
        <Circle size={40} />
        <span className="min-w-0 flex-1">
          <Line size="body">
            <TextLine height={13} width="56%" />
          </Line>
          <Line size="meta" className="mt-0.5">
            <TextLine height={10} width="32%" />
          </Line>
        </span>
        <span className="flex shrink-0 flex-col items-end gap-1.5">
          <Line size="body">
            <TextLine height={13} width={64} />
          </Line>
          <span className="flex min-h-11 items-center">
            <Block width={51} height={31} radius={999} />
          </span>
        </span>
      </div>
    </>
  );
}

/** Bills in due order: a section label, then a card of rows. */
export function BillsSkeleton() {
  return (
    <div data-skeleton="bills" aria-busy="true">
      {["Overdue", "This week", "Later"].map((group) => (
        <div key={group}>
          <div className="px-5 pt-5">
            <Line size="section">
              <TextLine height={17} width={96} />
            </Line>
          </div>
          <Card className="mx-4 mt-2 overflow-hidden">
            <BillBone first />
            <BillBone />
          </Card>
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
export function GoalsSkeleton({ wide = false }: { wide?: boolean }) {
  const inset = wide ? "" : "px-5";
  return (
    <div data-skeleton="goals" aria-busy="true">
      <Line size="meta" className={inset}>
        <TextLine height={12} width={72} />
      </Line>
      <div className={`mt-2.5 space-y-2.5 ${inset}`}>
        {[0, 1, 2, 3].map((index) => (
          <Card key={index} className="flex min-h-11 items-center gap-4 p-4">
            <Circle size={72} />
            <span className="min-w-0 flex-1">
              <Line size="section">
                <TextLine height={17} width={140} />
              </Line>
              <Line size="meta" className="mt-0.5">
                <TextLine height={10} width={108} />
              </Line>
              <Line size="body" className="mt-1">
                <TextLine height={13} width={168} />
              </Line>
            </span>
            <span aria-hidden="true" className="h-[18px] w-[18px] shrink-0" />
          </Card>
        ))}
      </div>
    </div>
  );
}

/** One account row: the glyph, the name over its source line, and the balance. */
function AccountBone({ first = false }: { first?: boolean }) {
  return (
    <>
      {first ? null : <span aria-hidden="true" className="mx-4 block h-px bg-tab-line" />}
      <div className="flex min-h-14 items-center gap-3 px-4 py-2.5">
        <Circle size={40} />
        <span className="min-w-0 flex-1">
          <Line size="body">
            <TextLine height={13} width="52%" />
          </Line>
          <Line size="meta" className="mt-0.5">
            <TextLine height={10} width="36%" />
          </Line>
        </span>
        <TextLine height={13} width={72} />
      </div>
    </>
  );
}

/** Net worth with assets and liabilities, then a group heading with its total over a card of accounts. */
export function AccountsSkeleton({ wide = false }: { wide?: boolean }) {
  const inset = wide ? "" : "mx-4";
  return (
    <div data-skeleton="accounts" aria-busy="true">
      <Card className={`${inset} p-4`}>
        <Line size="meta">
          <TextLine height={12} width={72} />
        </Line>
        <span className="mt-1 flex h-9 items-center">
          <TextLine height={24} width={180} />
        </span>
        <div className="mt-3 grid grid-cols-2 gap-3">
          {[48, 64].map((width) => (
            <span key={width}>
              <Line size="meta">
                <TextLine height={10} width={width} />
              </Line>
              <Line size="section" className="mt-1">
                <TextLine height={17} width={88} />
              </Line>
            </span>
          ))}
        </div>
        <Line size="meta" className="mt-3">
          <TextLine height={10} width={156} />
        </Line>
      </Card>
      <Line size="section" className={`mt-5 ${wide ? "" : "px-5"}`}>
        <TextLine height={17} width={88} />
        <TextLine height={17} width={96} />
      </Line>
      <Card className={`${inset} mt-2 overflow-hidden`}>
        <AccountBone first />
        <AccountBone />
        <AccountBone />
        <AccountBone />
      </Card>
    </div>
  );
}
