import { MOTION } from "./motion.mjs";

/**
 * The launch screen (LS) is the first frame of a cold load: the server renders it at the top of
 * <body>, so it paints before any JavaScript runs. components/LaunchScreen.tsx fades it out once the
 * app has hydrated and the first screen marks itself ready, then removes it. Client-side navigation
 * keeps the root layout mounted, so it never comes back until the next full load.
 *
 * minMs:         the earliest it leaves, counted from navigation start, so a fast load does not flash it.
 * waitMs:        the longest it waits for the first screen after hydration, then it leaves anyway.
 * fadeMs:        the fade out (MOTION.baseMs); reducedFadeMs under prefers-reduced-motion.
 * fallbackMs:    a CSS animation hides it at this point even if JavaScript never runs (app/globals.css).
 */
export const LAUNCH = {
  minMs: 350,
  waitMs: 1000,
  fadeMs: MOTION.baseMs,
  reducedFadeMs: MOTION.quickMs,
  fallbackMs: 4000,
};

/** A screen is ready when its root sets data-ready="true" (or "error", so a failed load is never hidden). */
export const FIRST_SCREEN = '#content [data-ready="true"], #content [data-ready="error"]';

export function firstScreenReady(doc) {
  return Boolean(doc && doc.querySelector(FIRST_SCREEN));
}

/** Leave once the first screen is ready and the minimum has passed, or once the wait runs out. */
export function shouldLeave({ sinceNavigation, sinceHydration, ready }) {
  if (sinceHydration >= LAUNCH.waitMs) return true;
  return Boolean(ready) && sinceNavigation >= LAUNCH.minMs;
}

/**
 * Runs in <head> before first paint. It sets the theme from the saved appearance (the same rules as
 * lib/appearance.mjs) so the launch screen and the page start in the right colors. It skips the
 * launch screen on /signin when the page carries an error, so nothing covers the message, and on a
 * full load that came from a joehub page (a same-origin referrer, such as Caps Save reloading
 * Spending with window.location.assign), because the app was already open.
 */
export const PREPAINT_SCRIPT = `(function(){var d=document.documentElement;var mode=null;try{mode=localStorage.getItem("joehub-appearance");}catch(e){}if(mode!=="light"&&mode!=="dark"&&mode!=="system")mode="system";try{var dark=mode==="dark"||(mode==="system"&&matchMedia("(prefers-color-scheme: dark)").matches);d.classList.toggle("dark",dark);d.dataset.appearance=mode;d.dataset.theme=dark?"dark":"light";}catch(e){}try{if(location.pathname==="/signin"&&/[?&]e=/.test(location.search))d.dataset.launch="skip";else if(document.referrer.indexOf(location.origin+"/")===0)d.dataset.launch="skip";}catch(e){}})();`;
