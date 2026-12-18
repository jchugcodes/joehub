"use client";

import { useEffect, useId, useRef } from "react";
import { Icon } from "./Icon";

type OverlayKeyboard = {
  boundingRect: { height: number };
  overlaysContent: boolean;
  addEventListener(type: "geometrychange", listener: () => void): void;
  removeEventListener(type: "geometrychange", listener: () => void): void;
};

export function overlayKeyboard() {
  return (navigator as Navigator & { virtualKeyboard?: OverlayKeyboard }).virtualKeyboard;
}

export function placeOnVisualViewport(node: HTMLElement, cap = 1) {
  const viewport = window.visualViewport;
  const keyboard = overlayKeyboard()?.boundingRect;
  const overlay = keyboard && keyboard.height > 0 ? Math.round(keyboard.height) : 0;
  const fromViewport = viewport ? Math.max(0, Math.round(window.innerHeight - viewport.offsetTop - viewport.height)) : 0;
  const bottom = Math.max(fromViewport, overlay);
  const visible = viewport ? Math.round(viewport.height) : window.innerHeight;
  const height = Math.max(180, Math.min(visible, window.innerHeight - bottom, Math.round(window.innerHeight * cap)));
  node.style.bottom = `${bottom}px`;
  node.style.height = `${height}px`;
  node.style.maxHeight = `${height}px`;
}

/** Local sheet. Escape closes it and Tab stays inside. Not part of the API. */
export function Sheet({
  title,
  onClose,
  children,
  frame = false,
  dock = "sheet",
  actions = null,
  aside = null,
  titleClassName,
  corner = null,
  formId,
  saveLabel = "Save",
  saveDisabled = false,
  saveTone = "ink",
  header = "default",
  footer = null,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  /** Finance category sheet (frame 1:10). Journal keeps the earlier sheet. */
  frame?: boolean;
  /** Phone sheet, or the desktop tasks panel with header actions. */
  dock?: "sheet" | "panel";
  actions?: React.ReactNode;
  /** Header control on the title row, such as the task Delete link. */
  aside?: React.ReactNode;
  /** Tasks passes the Outfit section style. The default stays the Finance sheet. */
  titleClassName?: string;
  /** Replaces the phone close control. Desktop panels keep `actions`. */
  corner?: React.ReactNode;
  /** Phone sheets put Cancel and Save in the header and submit this form. */
  formId?: string;
  saveLabel?: string;
  saveDisabled?: boolean;
  /** Warn paints the header action red. Used by Delete list. */
  saveTone?: "ink" | "warn";
  /** Tasks and Grocery center Cancel, the title, and Save. Finance keeps the default panel header. */
  header?: "default" | "slim";
  /** Quiet action pinned under the fields, such as Delete. Stays on screen while the form scrolls. */
  footer?: React.ReactNode;
}) {
  const panelRef = useRef<HTMLElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const node = panelRef.current ?? sheetRef.current;
    const previous = document.activeElement as HTMLElement | null;
    const focusable = () =>
      [...(node?.querySelectorAll<HTMLElement>("button, input, textarea, select, a[href], [tabindex]") ?? [])].filter(
        (el) => !el.hasAttribute("disabled") && el.tabIndex !== -1,
      );
    const preferred = node?.querySelector<HTMLElement>("[data-autofocus]");
    // The sheet is still rising: focus without scrolling, so the page does not jump to meet it.
    (preferred && !preferred.hasAttribute("disabled") ? preferred : focusable()[0])?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const items = focusable();
      if (!items.length || !node) return;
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
    return () => {
      document.removeEventListener("keydown", onKey);
      previous?.focus();
    };
  }, []);

  useEffect(() => {
    const node = sheetRef.current;
    if (!node || dock === "panel" || !formId) return;
    const place = () => placeOnVisualViewport(node);
    place();
    const viewport = window.visualViewport;
    const keyboard = overlayKeyboard();
    const previousOverlay = keyboard?.overlaysContent;
    if (keyboard) keyboard.overlaysContent = true;
    viewport?.addEventListener("resize", place);
    viewport?.addEventListener("scroll", place);
    keyboard?.addEventListener("geometrychange", place);
    window.addEventListener("resize", place);
    return () => {
      viewport?.removeEventListener("resize", place);
      viewport?.removeEventListener("scroll", place);
      keyboard?.removeEventListener("geometrychange", place);
      window.removeEventListener("resize", place);
      if (keyboard) keyboard.overlaysContent = previousOverlay ?? false;
    };
  }, [dock, formId]);

  if (dock === "panel") {
    const slim = header === "slim";
    return (
      <aside
        ref={panelRef}
        role="dialog"
        aria-modal="false"
        aria-labelledby={titleId}
        className="panel-enter sticky top-2 flex max-h-[calc(100dvh-7rem)] w-[420px] shrink-0 flex-col overflow-hidden rounded-[20px] border border-ink bg-surface shadow-overlay"
      >
        <div className={`flex items-center border-b border-line ${slim ? "gap-1 px-1 py-1" : "justify-between gap-3 px-4 py-3"}`}>
          {slim ? (
            <button type="button" className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center px-3 text-body font-medium text-muted" onClick={onClose}>
              Cancel
            </button>
          ) : null}
          <h2 id={titleId} className={slim ? `min-w-0 flex-1 truncate text-center ${titleClassName || "text-section font-medium"}` : titleClassName || "text-ui-18 font-bold"}>{title}</h2>
          <div className="flex items-center gap-2">
            {aside}
            {slim && formId ? (
              <button
                type="submit"
                form={formId}
                disabled={saveDisabled}
                className={`inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl px-3 text-body font-medium disabled:opacity-50 ${saveTone === "warn" ? "bg-warn text-on-warn" : "bg-brand text-on-brand"}`}
              >
                {saveLabel}
              </button>
            ) : slim ? null : (
              actions
            )}
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">{children}</div>
      </aside>
    );
  }

  if (formId || header === "slim") {
    return (
      <div className="fixed inset-0 z-40">
        <button type="button" className="scrim scrim-enter absolute inset-0 cursor-default" aria-label={`Close ${title}`} onClick={onClose} />
        <div
          ref={sheetRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          data-sheet="form"
          // Full-height form sheets are solid: a blur this large, moving for the whole rise, is the costliest
          // thing on an older iPhone, and almost nothing would show through it anyway.
          className="sheet-enter fixed inset-x-0 z-10 mx-auto flex w-full max-w-full min-h-0 flex-col overflow-hidden rounded-t-sheetTop bg-surface shadow-overlay"
          style={{ bottom: 0, height: "100dvh", maxHeight: "100dvh" }}
        >
          <div className="shrink-0 px-1 pt-2">
            <div className="mx-auto h-1 w-8 rounded-full bg-line" />
            <div className="mt-1 flex items-center gap-1">
              <button
                type="button"
                className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center px-3 text-body font-medium text-muted"
                onMouseDown={(event) => event.preventDefault()}
                onClick={onClose}
              >
                Cancel
              </button>
              <h2 id={titleId} className={`min-w-0 flex-1 truncate text-center ${titleClassName || "text-section font-medium"}`}>
                {title}
              </h2>
              {formId ? (
              <button
                type="submit"
                form={formId}
                disabled={saveDisabled}
                onMouseDown={(event) => event.preventDefault()}
                className={`inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl px-3 text-body font-medium disabled:opacity-50 ${saveTone === "warn" ? "bg-warn text-on-warn" : "bg-brand text-on-brand"}`}
              >
                {saveLabel}
              </button>
              ) : <span className="inline-flex min-h-11 min-w-11" />}
            </div>
          </div>
          <div className={`min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-5 ${footer ? "pb-4" : "pb-8"}`}>{children}</div>
          {footer ? <div className="shrink-0 px-5 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-1">{footer}</div> : null}
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center">
      <button type="button" className="scrim scrim-enter absolute inset-0 z-0 cursor-default" aria-label={`Close ${title}`} onClick={onClose} />
      <div
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={
          frame
            ? "glass-overlay sheet-enter relative z-10 flex max-h-[calc(100dvh-env(safe-area-inset-top)-env(safe-area-inset-bottom))] w-full max-w-phone flex-col overflow-hidden rounded-t-sheetTop shadow-overlay"
            : "glass-overlay sheet-enter relative z-10 max-h-[85vh] w-full max-w-lg overflow-y-auto rounded-t-sheetTop p-4 pb-8 shadow-overlay"
        }
      >
        <div className={frame ? "shrink-0 px-5 pt-3" : ""}>
          <div className={`mx-auto rounded-full ${frame ? "h-1.5 w-10 bg-support-handle" : "mb-3 h-1 w-10 bg-line"}`} />
          <div className={`flex items-center justify-between gap-3 ${frame ? "mt-4" : "mb-2"}`}>
            <h2 id={titleId} className={titleClassName || (frame ? "min-w-0 text-ui-18 font-bold" : "text-xl font-semibold")}>
              {title}
            </h2>
            {corner ?? aside ?? (
              <button
                type="button"
                className={frame ? "grid h-11 w-11 shrink-0 place-items-center border-0 bg-transparent p-0 text-muted" : "shrink-0 rounded-full px-2 py-1 text-xl leading-none"}
                onClick={onClose}
                aria-label="Close"
              >
                {frame ? <Icon name="close" size={22} /> : "×"}
              </button>
            )}
          </div>
        </div>
        {frame ? <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-[max(1rem,env(safe-area-inset-bottom))]">{children}</div> : children}
      </div>
    </div>
  );
}
