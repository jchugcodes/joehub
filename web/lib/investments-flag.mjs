import { productionNav } from "./live-pages.mjs";

/**
 * Investments ships hidden. Preview and local dev show it. Production hides the page and the route unless
 * JOEHUB_SHOW_INVESTMENTS=1. It is not in any nav, and live-pages.mjs is left as it is.
 */
export function investmentsVisible(env = process.env) {
  return !productionNav(env) || env.JOEHUB_SHOW_INVESTMENTS === "1";
}
