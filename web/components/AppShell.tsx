"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useLayoutEffect, useRef } from "react";
import { Icon } from "./Icon";
import { applyAppearance } from "../lib/appearance.mjs";
import { installExpiredFetch } from "../lib/expired-fetch.mjs";
import { DEV_PRIMARY, LIVE_PRIMARY } from "../lib/live-pages.mjs";
import { useOverlays, useProductionNav } from "./LivePages";

function matches(tab: { href: string; label: string }, pathname: string) {
  if (tab.label === "Home") return pathname === "/" || pathname.startsWith("/tasks") || pathname.startsWith("/grocery");
  if (tab.href === "/") return pathname === "/" || pathname.startsWith("/tasks");
  return pathname === tab.href || pathname.startsWith(`${tab.href}/`);
}

// The selected tab is the v10 selected-nav state on every tab: accent text on a light brand-fill pill.
const ACTIVE_TEXT = "text-accent";
const ACTIVE_PILL = "bg-brand/[0.14]";
// Other tabs use the AA muted text, so their labels pass on the glass bar (tests/depth.test.mjs).
const INACTIVE_TEXT = "text-muted-aa";
// The pill and colors cross-fade between tabs instead of jumping.
const TAB_FADE = "transition-colors duration-quick ease-fade";

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();

  useEffect(() => installExpiredFetch(window), []);

  useLayoutEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => applyAppearance();
    apply();
    media.addEventListener("change", apply);
    window.addEventListener("joehub-appearance", apply);
    window.addEventListener("storage", apply);
    return () => {
      media.removeEventListener("change", apply);
      window.removeEventListener("joehub-appearance", apply);
      window.removeEventListener("storage", apply);
    };
  }, []);

  const tasksScreen = pathname.startsWith("/tasks");
  const groceryScreen = pathname.startsWith("/grocery");
  const financeScreen = pathname.startsWith("/finance");
  const outfitScreen = tasksScreen || groceryScreen || financeScreen;
  const navRef = useRef<HTMLElement>(null);
  const production = useProductionNav();
  const overlays = useOverlays();
  const tabs = production ? LIVE_PRIMARY : DEV_PRIMARY;
  const signin = pathname === "/signin";
  const wideColumn = pathname.startsWith("/tasks") || pathname.startsWith("/grocery") || pathname.startsWith("/finance") || pathname.startsWith("/more/settings") || (overlays && pathname.startsWith("/jobs")) || (overlays && pathname.startsWith("/journal"));

  useEffect(() => {
    const nav = navRef.current;
    if (!nav) {
      document.documentElement.style.setProperty("--primary-nav-height", "0px");
      return;
    }
    const apply = () => document.documentElement.style.setProperty("--primary-nav-height", `${nav.offsetHeight}px`);
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(nav);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="min-h-screen bg-page text-ink">
      <a className="sr-only" href="#content">
        Skip to content
      </a>
      {/* Tasks and Grocery widen on desktop. The tab bar stays a full-width bar so it does not cover the column. */}
      <main
        id="content"
        className={`mx-auto w-full min-w-0 pt-2 ${wideColumn ? "max-w-[1080px]" : "max-w-phone"} pb-[calc(var(--primary-nav-height,84px)+28px)]`}
      >
        {children}
      </main>
      {signin ? null : (
      <nav ref={navRef} aria-label="Primary" className="fixed inset-x-0 bottom-0 z-30">
        {/* The floating level: a glass bar (app/globals.css), so the page reads as passing under it. */}
        <ul className="glass-bar flex min-h-[84px] w-full min-w-0 items-stretch border-t border-tab-line px-2 py-2">
          {tabs.map((tab) => {
            const current = matches(tab, pathname);
            const tone = current ? ACTIVE_TEXT : INACTIVE_TEXT;
            const pill = current ? ACTIVE_PILL : "";
            return (
              <li key={tab.href} className="flex min-w-0 flex-1 basis-0">
                <Link
                  href={tab.href}
                  aria-current={current ? "page" : undefined}
                  className={`flex min-h-11 w-full min-w-0 flex-col items-center justify-center gap-1 px-0.5 text-center leading-tight ${TAB_FADE} ${production ? `text-ui-10.5 ${current ? "font-semibold" : "font-medium"}` : financeScreen ? `finance-type text-ui-10.5 ${current ? "font-semibold" : "font-medium"}` : outfitScreen ? `${groceryScreen ? "grocery-type" : "tasks-type"} text-meta font-normal` : `text-ui-10.5 ${current ? "font-semibold" : "font-medium"}`} ${tone}`}
                >
                  <span className={`rounded-full px-3 py-1 ${TAB_FADE} ${pill} ${current ? tone : ""}`}>
                    <Icon name={tab.icon} size={22} strokeWidth={current ? 2.2 : 1.8} />
                  </span>
                  <span className="w-full whitespace-normal break-words">{tab.label}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
      )}
    </div>
  );
}
