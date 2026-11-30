"use client";

import { useEffect, useState } from "react";
import { BrandMark, Wordmark } from "./Brand";
import { firstScreenReady, LAUNCH, shouldLeave } from "../lib/launch.mjs";
import { prefersReducedMotion } from "../lib/motion.mjs";

/**
 * The first frame of a cold load: the tile, the wordmark, and the running version, on the page color.
 * It shows nothing from the account. See lib/launch.mjs for when it leaves.
 */
export function LaunchScreen({ version }: { version: string }) {
  const [phase, setPhase] = useState<"on" | "out" | "gone">("on");

  useEffect(() => {
    if (document.documentElement.dataset.launch === "skip") {
      setPhase("gone");
      return;
    }
    const hydratedAt = performance.now();
    let timer = 0;
    const leave = () => {
      setPhase("out");
      timer = window.setTimeout(() => setPhase("gone"), prefersReducedMotion() ? LAUNCH.reducedFadeMs : LAUNCH.fadeMs);
    };
    const check = () => {
      const now = performance.now();
      if (shouldLeave({ sinceNavigation: now, sinceHydration: now - hydratedAt, ready: firstScreenReady(document) })) leave();
      else timer = window.setTimeout(check, 50);
    };
    check();
    return () => window.clearTimeout(timer);
  }, []);

  if (phase === "gone") return null;
  return (
    <div className="launch-screen" data-launch={phase} aria-hidden="true">
      <div className="launch-lockup">
        <BrandMark size={64} />
        <Wordmark height={30} className="text-ink" />
      </div>
      <p className="launch-version">joehub {version}</p>
    </div>
  );
}
