"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AddSheet, type AddKind } from "./AddSheet";
import { ADD_DONE, ADD_HREF } from "../lib/add.mjs";
import { BrandMark } from "./Brand";
import { Icon } from "./Icon";
import { applyAppearance } from "../lib/appearance.mjs";
import { installExpiredFetch } from "../lib/expired-fetch.mjs";
import { ADD_TAB, PRIMARY, primaryTabFor } from "../lib/live-pages.mjs";
import { useOverlays } from "./LivePages";

// The selected tab is the selected-nav state on every tab: accent text on a light brand wash.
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

  const navRef = useRef<HTMLElement>(null);
  const overlays = useOverlays();
  const selected = primaryTabFor(pathname);
  const [adding, setAdding] = useState(false);
  const [added, setAdded] = useState<AddKind | "">("");

  // The note after a save stays a few seconds, then goes.
  useEffect(() => {
    if (!added) return;
    const timer = setTimeout(() => setAdded(""), 4000);
    return () => clearTimeout(timer);
  }, [added]);
  const signin = pathname === "/signin";
  const wideColumn = pathname === "/" || pathname.startsWith("/tasks") || pathname.startsWith("/grocery") || pathname.startsWith("/finance") || pathname.startsWith("/more/settings") || (overlays && pathname.startsWith("/jobs")) || (overlays && pathname.startsWith("/journal"));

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
      <nav ref={navRef} aria-label="Primary" className="pointer-events-none fixed inset-x-0 bottom-0 z-30 px-3 pb-[calc(env(safe-area-inset-bottom)+10px)]">
        {/* TD: the floating glass bar (app/globals.css), five places with Add, the mark with a plus, in the middle. */}
        <ul className="glass-bar pointer-events-auto mx-auto grid min-h-[68px] w-full max-w-[480px] min-w-0 grid-cols-5 items-center rounded-[28px] px-1 shadow-floating">
          {PRIMARY.map((tab) => {
            if (tab.href === ADD_TAB) {
              return (
                <li key={tab.href} className="flex min-w-0 justify-center">
                  <button
                    type="button"
                    aria-label="Add"
                    aria-haspopup="dialog"
                    aria-expanded={adding}
                    data-capture="true"
                    onClick={() => setAdding(true)}
                    className="ds-focus relative grid h-14 w-14 place-items-center rounded-[18px] transition-transform duration-quick active:scale-95 motion-reduce:active:scale-100"
                  >
                    <BrandMark size={52} />
                    <Icon name="plus" size={20} strokeWidth={2.6} className="absolute left-[calc(50%+10px)] top-[calc(50%+10px)] -translate-x-1/2 -translate-y-1/2 text-on-brand" />
                  </button>
                </li>
              );
            }
            const current = selected === tab.href;
            return (
              <li key={tab.href} className="flex min-w-0">
                <Link
                  href={tab.href}
                  aria-current={current ? "page" : undefined}
                  className={`ds-focus flex min-h-14 w-full min-w-0 flex-col items-center justify-center gap-0.5 rounded-[20px] px-0.5 text-center font-outfit text-[0.6875rem] leading-[0.875rem] ${TAB_FADE} ${current ? `${ACTIVE_PILL} ${ACTIVE_TEXT} font-semibold` : `${INACTIVE_TEXT} font-medium`}`}
                >
                  <Icon name={tab.icon} size={22} strokeWidth={current ? 2.2 : 1.8} />
                  <span className="w-full truncate">{tab.label}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
      )}
      {adding ? <AddSheet onClose={() => setAdding(false)} onSaved={setAdded} /> : null}
      {added ? (
        <div className="pointer-events-none fixed inset-x-0 bottom-[calc(var(--primary-nav-height,84px)+12px)] z-30 flex justify-center px-4">
          <div role="status" data-added={added} className="reveal pointer-events-auto flex min-h-tap w-full max-w-md items-center justify-between gap-3 rounded-card bg-surface pl-4 font-outfit text-ui-16 font-medium shadow-floating">
            <span className="flex min-w-0 items-center gap-2 truncate">
              <Icon name="check" size={20} />
              {(ADD_DONE as Record<AddKind, string>)[added]}
            </span>
            {pathname.startsWith((ADD_HREF as Record<AddKind, string>)[added]) ? null : (
              <Link href={(ADD_HREF as Record<AddKind, string>)[added]} onClick={() => setAdded("")} className="inline-flex min-h-tap shrink-0 items-center px-4 text-accent">
                Open
              </Link>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
