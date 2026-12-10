"use client";

import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { JobEditor, useJobs } from "./JobsData";
import { PullSpinner, RefreshControl } from "./PullRefresh";
import { JobsViews } from "./JobsViews";
import { JobsTabs } from "./JobsTabs";
import { useOverlayHolds, useOverlays, useSkeletonHolds, useSkeletons } from "./LivePages";
import { JobsSkeleton, LoadError, RefreshBar } from "./Skeleton";
import { useSkeletonPhase } from "./SkeletonHold";
import { focusReturnSelector, readOverlayHold } from "../lib/overlay-motion.mjs";
import { readSkeletonHold } from "../lib/skeleton-gate.mjs";

type View = "list" | "loading" | "empty" | "error";

function viewFrom(value: string | null): View {
  if (value === "loading" || value === "empty" || value === "error") return value;
  return "list";
}

export function JobsScreen() {
  const search = useSearchParams();
  const requested = search.get("view");
  const skeletonOn = useSkeletons();
  const holdsOn = useSkeletonHolds();
  const hold = readSkeletonHold(search, holdsOn);
  const overlayOn = useOverlays();
  const overlayHold = readOverlayHold(search, useOverlayHolds());
  const [view, setView] = useState<View>(viewFrom(requested));
  const [wide, setWide] = useState(false);
  const [tone, setTone] = useState("");
  const jobs = useJobs();
  const editorOpen = jobs.mode !== "";
  const { phase, refreshing } = useSkeletonPhase(skeletonOn, hold, view === "loading", view === "list");
  const bones = skeletonOn && (hold === "skel" || (view === "loading" && phase === "skeleton"));
  const showError = skeletonOn && hold === "error";
  const showEmptyHold = skeletonOn && hold === "empty";
  const blocked = bones || showError || showEmptyHold;
  const panelOffline = overlayHold === "offline" || tone === "offline";

  useEffect(() => {
    setView(viewFrom(requested));
  }, [requested]);

  useEffect(() => {
    const media = window.matchMedia("(min-width: 1024px)");
    const apply = () => setWide(media.matches);
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, []);

  useEffect(() => {
    if (!overlayOn) return;
    const onOffline = () => setTone("offline");
    const onOnline = () => setTone("");
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    if (typeof navigator !== "undefined" && navigator.onLine === false) setTone("offline");
    return () => {
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
    };
  }, [overlayOn]);

  useEffect(() => {
    if (!overlayOn) return;
    const back = sessionStorage.getItem("joehub.jobs.return");
    if (!back) return;
    const selector = focusReturnSelector(back);
    const link = selector ? document.querySelector(selector) : null;
    if (link instanceof HTMLElement) link.focus();
    sessionStorage.removeItem("joehub.jobs.return");
  }, [overlayOn]);

  function retry() {
    setView("list");
    void jobs.load();
  }

  const list = (
    <div className="min-w-0">
      <header className="relative flex items-start justify-between px-5">
        {refreshing ? <RefreshBar /> : null}
        <div>
          <p className="text-ui-13 text-muted">Jobs</p>
          <h1 className="text-ui-22 font-bold text-ink">Pipeline</h1>
        </div>
        <RefreshControl pull={jobs.pull} />
      </header>
      <PullSpinner pull={jobs.pull} />
      {view === "list" && !showError && !showEmptyHold ? <JobsTabs current="Overview" /> : null}
      {overlayOn && panelOffline ? (
        <p role="status" data-state="offline" className="mx-5 mt-3 rounded-2xl bg-table-header px-4 py-3 text-left text-body text-ink dark:bg-white/10">
          You are offline.
        </p>
      ) : null}
      {bones ? <JobsSkeleton /> : null}
      {showError ? <LoadError onRetry={retry} /> : null}
      {showEmptyHold ? <p className="px-5 py-16 text-center text-body" data-state="empty">No jobs.</p> : null}
      {!blocked ? (
        <JobsViews state={jobs} forced={view === "list" ? "" : view} onRetry={retry} />
      ) : null}
    </div>
  );

  return (
    <div className="min-w-0" data-layout={wide ? "panel" : "sheet"}>
      <div className={wide && editorOpen ? "flex min-w-0 items-start gap-6" : "min-w-0"}>
        <div className="min-w-0 flex-1">{list}</div>
        {wide && editorOpen ? <JobEditor state={jobs} wide /> : null}
      </div>
      {!wide && editorOpen ? <JobEditor state={jobs} wide={false} /> : null}
    </div>
  );
}
