"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type TouchEvent } from "react";
import { OVERLAY_EASE, overlayDurations, overlayEscape, shouldCloseOutside, shouldDismissSwipe } from "../lib/overlay-motion.mjs";

function useReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => setReduced(media.matches);
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, []);
  return reduced;
}

export function PanelHeader({
  title,
  onClose,
  onBack,
  action = null,
  slim = false,
}: {
  title: string;
  onClose: () => void;
  onBack?: () => void;
  action?: ReactNode;
  slim?: boolean;
}) {
  const dismissControl = slim ? null : (
    <button type="button" onClick={onBack || onClose} aria-label={onBack ? "Back" : "Close"} className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--ink)]">
      {onBack ? (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M15 18l-6-6 6-6" />
        </svg>
      ) : (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
          <path d="M6 6l12 12M18 6L6 18" />
        </svg>
      )}
    </button>
  );
  if (slim) {
    return (
      <div className="flex h-11 shrink-0 items-center border-b border-line px-4">
        <div className="flex min-w-0 flex-1 items-baseline">
          <button type="button" onClick={onBack || onClose} className="inline-flex h-11 min-w-11 shrink-0 items-start justify-center px-0 pb-0 pt-3 text-body text-ink">
            <span>Cancel</span>
          </button>
          <h2 className="min-w-0 flex-1 truncate text-center text-section font-medium text-ink">{title}</h2>
        </div>
        <div className="flex shrink-0 items-center">{action}</div>
      </div>
    );
  }
  return (
    <div className="flex h-11 shrink-0 items-center border-b border-line pl-1 pr-2">
      {dismissControl}
      <h2 className="min-w-0 flex-1 truncate text-left text-section font-medium text-ink">{title}</h2>
      {action ? <div className="flex shrink-0 items-center">{action}</div> : null}
    </div>
  );
}

function DesktopPin({ children }: { children: ReactNode }) {
  const slotRef = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState({ top: 0, right: 0, width: 440 });
  useLayoutEffect(() => {
    const probe = document.createElement("div");
    probe.setAttribute("data-overlay", "safe-bottom");
    probe.style.cssText = "position:fixed;left:0;width:0;height:env(safe-area-inset-bottom);pointer-events:none;visibility:hidden";
    document.body.appendChild(probe);
    const update = () => {
      const node = slotRef.current;
      if (!node) return;
      const rect = node.getBoundingClientRect();
      const bar = document.querySelector('nav[aria-label="Primary"]');
      const barHeight = bar ? bar.getBoundingClientRect().height : 84;
      const inset = barHeight + probe.getBoundingClientRect().height;
      const rawTop = Math.max(0, rect.top);
      const top = Math.min(Math.round(rawTop), Math.max(0, Math.floor(window.innerHeight - inset)));
      const next = {
        top,
        right: Math.max(0, Math.round(window.innerWidth - rect.right)),
        width: Math.round(rect.width) || 440,
      };
      setPlace((prev) => (prev.top === next.top && prev.right === next.right && prev.width === next.width ? prev : next));
    };
    update();
    const frame = requestAnimationFrame(update);
    const observer = new ResizeObserver(update);
    observer.observe(document.body);
    const bar = document.querySelector('nav[aria-label="Primary"]');
    if (bar) observer.observe(bar);
    window.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    return () => {
      cancelAnimationFrame(frame);
      probe.remove();
      observer.disconnect();
      window.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
    };
  }, []);
  return (
    <div ref={slotRef} className="w-[440px] shrink-0 self-start" data-overlay="slot">
      <div
        className="fixed z-40"
        data-overlay="desktop"
        style={{ top: place.top, bottom: "calc(var(--primary-nav-height, 84px) + env(safe-area-inset-bottom))", right: place.right, width: place.width, clipPath: "inset(0 0 0 -48px)" }}
      >
        {children}
      </div>
    </div>
  );
}

export function ConfirmDialog({
  title,
  detail,
  error,
  onCancel,
  onConfirm,
  confirmLabel = "Delete",
  confirmClassName,
  confirmDisabled = false,
  children,
}: {
  children?: ReactNode;
  title: string;
  detail?: string;
  error?: string;
  onCancel: () => void;
  onConfirm: () => void;
  confirmLabel?: string;
  confirmClassName?: string;
  confirmDisabled?: boolean;
}) {
  const titleId = useId();
  const detailId = useId();
  return (
    <div className="scrim scrim-enter fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={detail ? detailId : undefined}
        className="dialog-enter w-full max-w-[280px] rounded-[20px] bg-surface p-4 shadow-overlay"
      >
        <h2 id={titleId} className="text-center text-section font-medium">
          {title}
        </h2>
        {detail ? (
          <p id={detailId} className="mt-2 text-center text-body text-ink">
            {detail}
          </p>
        ) : null}
        {children}
        {error ? <p className="mt-2 text-center text-meta font-medium text-warn">{error}</p> : null}
        <div className="mt-4 flex gap-2">
          <button
            type="button"
            onClick={onConfirm}
            disabled={confirmDisabled}
            className={confirmClassName || "order-2 inline-flex h-11 flex-1 items-center justify-center rounded-xl bg-warn text-body font-medium text-on-warn disabled:opacity-50"}
          >
            {confirmLabel}
          </button>
          <button type="button" onClick={onCancel} className="order-1 inline-flex h-11 min-w-11 flex-1 items-center justify-center rounded-xl border border-line bg-surface text-body font-medium">
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

export function OverlayPanel({
  wide,
  title,
  onClose,
  onBack,
  action = null,
  slim = false,
  form = false,
  nested = false,
  confirming = false,
  sheet = false,
  depth = 0,
  children,
}: {
  wide: boolean;
  title: string;
  onClose: () => void;
  onBack?: () => void;
  action?: ReactNode;
  slim?: boolean;
  form?: boolean;
  nested?: boolean;
  confirming?: boolean;
  sheet?: boolean;
  depth?: number;
  children: ReactNode;
}) {
  const reduced = useReducedMotion();
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  const backRef = useRef(onBack);
  const depthRef = useRef(depth);
  const leaveTimer = useRef(0);
  closeRef.current = onClose;
  backRef.current = onBack;
  const durations = overlayDurations(reduced);
  const openMs = wide ? durations.desktopOpen : durations.phoneOpen;
  const closeMs = wide ? durations.desktopClose : durations.phoneClose;
  const closeMsRef = useRef(closeMs);
  closeMsRef.current = closeMs;
  const [phase, setPhase] = useState<"enter" | "open" | "leave">("enter");
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const [stack, setStack] = useState("");

  useEffect(() => {
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => {
        if (phaseRef.current === "enter") setPhase("open");
      });
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, []);

  useEffect(() => {
    if (depth === depthRef.current) return;
    setStack(depth > depthRef.current ? "push" : "pop");
    depthRef.current = depth;
  }, [depth]);

  useEffect(() => {
    const node = viewRef.current;
    if (!node || !stack) return;
    const easing = OVERLAY_EASE;
    const animation = reduced
      ? node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: durations.push, easing })
      : node.animate(
          [{ transform: stack === "pop" ? "translateX(-40%)" : "translateX(100%)" }, { transform: "translateX(0)" }],
          { duration: durations.push, easing },
        );
    return () => animation.cancel();
  }, [stack, depth, title, reduced, durations.push]);

  function dismiss() {
    if (phaseRef.current === "leave") return;
    setPhase("leave");
    window.clearTimeout(leaveTimer.current);
    leaveTimer.current = window.setTimeout(() => closeRef.current(), closeMsRef.current);
  }

  useEffect(() => () => window.clearTimeout(leaveTimer.current), []);

  useEffect(() => {
    if (wide) return;
    const y = window.scrollY;
    const body = document.body;
    body.style.position = "fixed";
    body.style.top = `-${y}px`;
    body.style.left = "0";
    body.style.right = "0";
    return () => {
      body.style.position = "";
      body.style.top = "";
      body.style.left = "";
      body.style.right = "";
      window.scrollTo(0, y);
    };
  }, [wide]);

  useEffect(() => {
    const node = panelRef.current;
    const focusable = () =>
      [...(node?.querySelectorAll<HTMLElement>("button, input, textarea, select, a[href], [tabindex]") ?? [])].filter((el) => !el.hasAttribute("disabled") && el.tabIndex !== -1);
    if (!confirming) {
      const preferred = node?.querySelector<HTMLElement>("[data-autofocus]");
      if (preferred && !preferred.hasAttribute("disabled")) preferred.focus();
      else focusable()[0]?.focus({ preventScroll: true, focusVisible: false } as FocusOptions);
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        const actionName = overlayEscape({ confirming, form, nested: Boolean(backRef.current) || nested });
        if (actionName === "confirm" || phaseRef.current === "leave") return;
        event.preventDefault();
        if ((actionName === "pop" || actionName === "form") && backRef.current) backRef.current();
        else dismiss();
        return;
      }
      if (wide || event.key !== "Tab") return;
      const items = focusable();
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [wide, confirming, form, nested, title]);

  useEffect(() => {
    if (!wide || confirming) return;
    let startX = 0;
    let startY = 0;
    let moved = 0;
    const down = (event: PointerEvent) => {
      if (panelRef.current?.contains(event.target as Node)) return;
      startX = event.clientX;
      startY = event.clientY;
      moved = 0;
    };
    const move = (event: PointerEvent) => {
      moved = Math.max(moved, Math.hypot(event.clientX - startX, event.clientY - startY));
    };
    const up = (event: PointerEvent) => {
      if (panelRef.current?.contains(event.target as Node)) return;
      const interactive = event.target instanceof Element && Boolean(event.target.closest("a, button, input, textarea, select, label, [role='switch']"));
      if (shouldCloseOutside({ moved, interactive })) dismiss();
    };
    document.addEventListener("pointerdown", down);
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", up);
    return () => {
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", up);
    };
  }, [wide, confirming]);

  function onTouchStart(event: TouchEvent) {
    if (wide || phaseRef.current === "leave") return;
    const touch = event.changedTouches[0];
    panelRef.current?.setAttribute("data-swipe-x", String(touch.clientX));
    panelRef.current?.setAttribute("data-swipe-t", String(performance.now()));
  }

  function onTouchMove(event: TouchEvent) {
    if (wide || phaseRef.current !== "open") return;
    const node = panelRef.current;
    if (!node) return;
    const startX = Number(node.getAttribute("data-swipe-x") || "0");
    const dx = Math.max(0, event.changedTouches[0].clientX - startX);
    node.style.transition = "none";
    node.style.transform = `translateX(${dx}px)`;
  }

  function onTouchEnd(event: TouchEvent) {
    if (wide || phaseRef.current === "leave") return;
    const node = panelRef.current;
    if (!node) return;
    const startX = Number(node.getAttribute("data-swipe-x") || "0");
    const startT = Number(node.getAttribute("data-swipe-t") || "0");
    const touch = event.changedTouches[0];
    const distance = touch.clientX - startX;
    const elapsed = Math.max(1, performance.now() - startT);
    const velocity = (distance / elapsed) * 1000;
    if (distance >= 8 && shouldDismissSwipe(distance, node.getBoundingClientRect().width, velocity)) {
      dismiss();
      return;
    }
    if (distance > 0) {
      node.style.transition = `transform ${durations.snap}ms ${OVERLAY_EASE}`;
      node.style.transform = "translateX(0)";
    }
  }

  const travel = phase === "leave" ? closeMs : openMs;
  const motion = reduced ? `opacity ${travel}ms ${OVERLAY_EASE}` : `transform ${travel}ms ${OVERLAY_EASE}`;
  const parked = phase !== "open";

  const panel = (
    <div
      ref={panelRef}
      role="dialog"
      aria-modal={wide ? undefined : true}
      aria-labelledby={titleId}
      data-overlay="panel"
      data-state={phase}
      data-sheet={sheet ? "form" : undefined}
      data-motion={reduced ? "fade" : "slide"}
      data-duration={String(travel)}
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
      // No shadow while parked off to the side before it enters, so it never shows as a strip at the edge.
      className={`pointer-events-auto flex min-h-0 flex-col overflow-hidden ${phase === "enter" ? "" : "shadow-overlay"} ${wide ? "absolute inset-0 border-l border-line bg-surface" : "glass-overlay absolute inset-y-0 right-0 w-[342px]"}`}
      style={{
        transform: reduced ? "none" : parked ? "translateX(100%)" : "translateX(0)",
        opacity: reduced ? (parked ? 0 : 1) : 1,
        transition: phase === "enter" ? "none" : motion,
        pointerEvents: "auto",
      }}
    >
      <span id={titleId} className="sr-only">
        {title}
      </span>
      <PanelHeader title={title} onClose={dismiss} onBack={onBack} action={action} slim={slim} />
      <div ref={viewRef} data-stack={stack || "idle"} className="min-h-0 flex-1 overflow-y-auto">
        {children}
      </div>
    </div>
  );

  if (wide) return <DesktopPin>{panel}</DesktopPin>;
  return (
    <div
      className="fixed inset-0 z-40"
      style={{ overflow: "clip" }}
      data-overlay="phone"
      onClick={(event) => {
        if (event.target === event.currentTarget) dismiss();
      }}
    >
      <div
        aria-hidden="true"
        data-overlay="scrim"
        onClick={dismiss}
        className="scrim absolute inset-0"
        style={{ opacity: phase === "open" ? 1 : 0, transition: phase === "enter" ? "none" : `opacity ${travel}ms ${OVERLAY_EASE}` }}
      />
      <button
        type="button"
        aria-label="Close"
        onClick={dismiss}
        className="pointer-events-auto absolute bottom-0 top-0 w-12 bg-transparent"
        style={{ right: 342 }}
      />
      {panel}
    </div>
  );
}
