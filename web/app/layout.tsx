import type { Metadata } from "next";
import localFont from "next/font/local";
import { Suspense } from "react";
import { AppShell } from "../components/AppShell";
import { LaunchScreen } from "../components/LaunchScreen";
import { LivePagesProvider } from "../components/LivePages";
import { PREPAINT_SCRIPT } from "../lib/launch.mjs";
import { productionNav } from "../lib/live-pages.mjs";
import { overlayHoldsEnabled, overlaysEnabled } from "../lib/overlay-flag.mjs";
import { skeletonHoldsEnabled, skeletonsEnabled } from "../lib/skeleton-flag.mjs";
import "./globals.css";

/** Same bytes as sources/fonts/DM-Sans-variable.ttf (SHA-256 8cd08d97…). next/font/local serves that file. */
const dmSans = localFont({
  src: "../fonts/DM-Sans-variable.ttf",
  variable: "--font-dm",
  weight: "100 1000",
  display: "block",
  adjustFontFallback: false,
});

/** Tasks, the Home tasks card, Grocery, and Finance use Outfit. Jobs, Journal, More, and the rest of Home stay on DM Sans. */
const outfit = localFont({
  src: "../fonts/Outfit-variable.ttf",
  variable: "--font-outfit",
  weight: "100 900",
  display: "block",
  adjustFontFallback: false,
  declarations: [{ prop: "font-optical-sizing", value: "none" }],
});

// The favicon, SVG icon, and home-screen icon are app/favicon.ico, app/icon.svg, and app/apple-icon.png,
// and app/manifest.ts is the web manifest. Next links all four. There is deliberately no
// apple-mobile-web-app-capable tag and no standalone display: see docs/DESIGN_SYSTEM.md.
export const metadata: Metadata = { title: "joehub" };

// Stamped at build time by next.config.ts from the commit being deployed (lib/version.mjs).
const VERSION = process.env.NEXT_PUBLIC_JOEHUB_VERSION || "dev";

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${dmSans.variable} ${outfit.variable}`} suppressHydrationWarning>
      <head>
        {/* Runs before first paint: the saved appearance, and whether the launch screen is skipped. */}
        <script id="joehub-prepaint" dangerouslySetInnerHTML={{ __html: PREPAINT_SCRIPT }} />
      </head>
      <body className="font-sans">
        <LaunchScreen version={VERSION} />
        <Suspense fallback={<main className="p-4">Loading joehub</main>}>
          <LivePagesProvider production={productionNav()} skeletons={skeletonsEnabled()} holds={skeletonHoldsEnabled()} overlays={overlaysEnabled()} overlayHolds={overlayHoldsEnabled()}>
            <AppShell>{children}</AppShell>
          </LivePagesProvider>
        </Suspense>
      </body>
    </html>
  );
}
