import type { NextConfig } from "next";
import { buildVersion } from "./lib/version.mjs";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // libSQL ships a native binding. Keep it out of the webpack server bundle.
  serverExternalPackages: ["@libsql/client", "libsql"],
  async redirects() {
    return [
      { source: "/finance/categories", destination: "/finance/spending", permanent: true },
      { source: "/finance/categories/:slug", destination: "/finance/spending?cat=:slug", permanent: true },
    ];
  },
  output: "standalone",
  env: {
    NEXT_PUBLIC_VERCEL_ENV: process.env.NEXT_PUBLIC_VERCEL_ENV || process.env.VERCEL_ENV || "",
    // The version and "What's new" for Settings, from the commit Vercel is building.
    ...buildVersion(process.env),
  },
  // Screenshot runs hide the Next dev badge so it does not sit on the frames.
  ...(process.env.JOEHUB_SCREENSHOTS === "1" ? { devIndicators: false as const } : {}),
  // fixtures.mjs reads this file with a URL next to the module. The tracer
  // does not always follow that read, so the standalone output includes it
  // for the routes that serve or render the synthetic rows.
  outputFileTracingIncludes: {
    "/api/finance/accounts": ["./lib/fixtures.json"],
    "/api/finance/accounts/[id]": ["./lib/fixtures.json"],
    "/api/finance/transactions": ["./lib/fixtures.json"],
    "/api/finance/transactions/[id]": ["./lib/fixtures.json"],
    "/api/finance/transactions/[id]/reset-ledger": ["./lib/fixtures.json"],
    "/api/finance/ledger/simulate-refresh": ["./lib/fixtures.json"],
    "/api/jobs/applications": ["./lib/fixtures.json"],
    "/api/jobs/statuses": ["./lib/fixtures.json"],
    "/api/journal/entries": ["./lib/fixtures.json"],
    "/api/journal/events": ["./lib/fixtures.json"],
    "/finance/accounts": ["./lib/fixtures.json"],
  },
};

export default nextConfig;
