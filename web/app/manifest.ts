import type { MetadataRoute } from "next";
import { BRAND } from "../lib/brand.mjs";

/**
 * Served at /manifest.webmanifest. Icons come from scripts/brand-icons.mjs.
 * display stays "browser" on purpose: a standalone home-screen app on iOS gets its own cookie jar and
 * handles the Google sign-in redirect differently, which could undo the sign-in fix from PR #85.
 * Whether joehub opens standalone is a separate decision for Joe.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "joehub",
    short_name: "joehub",
    description: "Tasks, groceries, and money in one quiet place.",
    display: "browser",
    background_color: BRAND.page,
    theme_color: BRAND.page,
    icons: [
      { src: "/brand/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/brand/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/brand/maskable-192.png", sizes: "192x192", type: "image/png", purpose: "maskable" },
      { src: "/brand/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
