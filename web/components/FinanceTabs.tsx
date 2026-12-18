"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { financeTabsFor } from "../lib/live-pages.mjs";
import { useProductionNav } from "./LivePages";

type Place = { href: string; also?: string[] };

function under(pathname: string, prefix: string) {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

function selected(pathname: string, place: Place) {
  if (place.href === "/finance") return pathname === "/finance";
  return [place.href, ...(place.also || [])].some((prefix) => under(pathname, prefix));
}

/**
 * FV: Finance's header. One row of four names (Now, Plan, Activity, Wealth) that is also the page title; the
 * selected name is ink at 600 with the slanted brand tick under it. On Plan and Wealth, a quiet row under it keeps
 * the screens they hold for now (Spending and Bills, Accounts and Goals) one tap away.
 */
export function FinanceTabs() {
  const pathname = usePathname() || "";
  const tabs = financeTabsFor(useProductionNav()) as (Place & { label: string; sub?: (Place & { label: string })[] })[];
  const current = tabs.find((tab) => selected(pathname, tab));
  const sub = current?.sub || [];
  // Browser tests wait for the row to be hydrated, not just painted.
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  return (
    <>
      <nav aria-label="Finance sections" data-tabs="title" className="finance-sections px-5">
        <div className="finance-tab-row" data-hydrated={hydrated ? "true" : undefined}>
          {tabs.map((tab) => {
            const on = tab === current;
            return (
              <Link key={tab.href} href={tab.href} aria-current={on ? "page" : undefined} className="finance-toptab ds-focus font-outfit">
                <span className="finance-tab-label">{tab.label}</span>
              </Link>
            );
          })}
        </div>
      </nav>
      {sub.length ? (
        <nav aria-label={`${current?.label} screens`} data-subtabs={current?.label} className="flex gap-1 px-5 pb-1">
          {sub.map((item) => {
            const on = selected(pathname, item);
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={on ? "page" : undefined}
                className={`ds-focus inline-flex min-h-tap items-center rounded-pill px-3 font-outfit text-[15px] leading-5 first:-ml-3 ${on ? "font-semibold text-ink" : "font-medium text-muted-strong"}`}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>
      ) : null}
    </>
  );
}
