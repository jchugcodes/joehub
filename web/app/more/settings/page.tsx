"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { AppearanceControl } from "../../../components/AppearanceControl";
import { Icon } from "../../../components/Icon";
import { settingsBack } from "../../../lib/settings-back.mjs";
import { releaseUrl } from "../../../lib/version.mjs";
import { Wordmark } from "../../../components/Brand";

// Stamped at build time by next.config.ts from the commit being deployed.
const VERSION = process.env.NEXT_PUBLIC_JOEHUB_VERSION || "dev";
const WHATS_NEW = process.env.NEXT_PUBLIC_JOEHUB_WHATS_NEW || "";
const RELEASE_URL = releaseUrl(VERSION);

export default function SettingsPage() {
  const router = useRouter();
  return (
    <div data-ready="true" className="finance-type min-w-0">
      <header className="pt-3">
        <p className="px-5 text-meta text-muted"><Wordmark /></p>
        <div className="flex items-center pl-2 pr-5">
          <button
            type="button"
            aria-label="Back"
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center"
            onClick={() => {
              const target = settingsBack(document.referrer, window.history.length, window.location.origin);
              if (target === "back") router.back();
              else router.push(target);
            }}
          >
            <Icon name="back" size={20} />
          </button>
          <h1 className="text-title font-medium">Settings</h1>
        </div>
      </header>
      <section className="reveal px-5 pt-6" aria-labelledby="appearance-label">
        <h2 id="appearance-label" className="text-section font-medium">
          Appearance
        </h2>
        <div className="mt-3">
          <AppearanceControl />
        </div>
      </section>
      <section className="reveal px-5 pt-8" aria-labelledby="data-label">
        <h2 id="data-label" className="text-section font-medium">
          Data
        </h2>
        <Link href="/more/settings/data" data-settings-link="data" className="card mt-3 flex min-h-14 max-w-[480px] items-center gap-3 px-4 py-3">
          <span className="min-w-0 flex-1">
            <span className="block text-body text-ink">Tables</span>
            <span className="block text-meta text-muted">Every table in the hub, read-only</span>
          </span>
          <Icon name="chevron" size={18} className="shrink-0 text-muted" />
        </Link>
      </section>
      <section className="reveal px-5 pt-8" aria-labelledby="about-label">
        <h2 id="about-label" className="text-section font-medium">
          About
        </h2>
        <p className="mt-3 text-body" data-version={VERSION}>
          joehub <span className="tabular-nums">{VERSION}</span>
        </p>
        {WHATS_NEW ? (
          <p className="mt-1 max-w-[480px] text-meta text-muted" data-whats-new>
            What&rsquo;s new: {WHATS_NEW}
          </p>
        ) : null}
        {RELEASE_URL ? (
          <a
            href={RELEASE_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-1 inline-flex min-h-11 items-center gap-1 text-meta font-medium text-accent"
            data-release-link
          >
            Release notes
            <Icon name="chevron" size={14} />
          </a>
        ) : null}
      </section>
    </div>
  );
}
