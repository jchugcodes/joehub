import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { V1_FROM_PR, buildVersion, isRelease, parseCommit, releaseFor, releaseUrl, versionFor } from "../lib/version.mjs";

const SCRIPT = fileURLToPath(new URL("../scripts/release-info.mjs", import.meta.url));

const SQUASH = `Add a quiet About section to Settings (#91)

Settings now shows the version that is running and one line on what changed.

Every merge to main gets a release with these notes.`;

const MERGE = `Merge pull request #84 from someone/feature-branch

Rename, note and tags on a transaction`;

test("a squash title gives the pull request number and the title without it", () => {
  const parsed = parseCommit(SQUASH);
  assert.equal(parsed.pr, 91);
  assert.equal(parsed.title, "Add a quiet About section to Settings");
  assert.equal(parsed.body, "Settings now shows the version that is running and one line on what changed.\n\nEvery merge to main gets a release with these notes.");
  assert.equal(versionFor(parsed.pr, "abcdef1234567"), "v0.91");
});

test("a merge commit takes the pull request title from its body", () => {
  const parsed = parseCommit(MERGE);
  assert.equal(parsed.pr, 84);
  assert.equal(parsed.title, "Rename, note and tags on a transaction");
  assert.equal(parsed.body, "");
  assert.equal(parseCommit("Merge pull request #7 from someone/branch").title, "");
  assert.equal(parseCommit("Merge pull request #7 from someone/branch").pr, 7);
});

test("the last (#NN) wins and only at the end of the title", () => {
  assert.equal(parseCommit('Revert "Add a thing (#80)" (#82)').pr, 82);
  assert.equal(parseCommit('Revert "Add a thing (#80)" (#82)').title, 'Revert "Add a thing (#80)"');
  assert.equal(parseCommit('Revert "Add a thing (#80)"').pr, null);
  assert.equal(parseCommit("Mention (#12) in the middle").pr, null);
  assert.equal(parseCommit("(#12)").pr, null);
  assert.equal(parseCommit("Windows line ends (#5)\r\n\r\nBody line.\r\n").body, "Body line.");
});

test("a commit with no pull request number falls back to the short sha, then dev", () => {
  const parsed = parseCommit("Fix a typo on a branch\n\nMore words.");
  assert.equal(parsed.pr, null);
  assert.equal(parsed.title, "Fix a typo on a branch");
  assert.equal(versionFor(parsed.pr, "0123456789abcdef"), "v0.0-0123456");
  assert.equal(versionFor(null, ""), "dev");
  assert.equal(versionFor(null, undefined), "dev");
  assert.equal(versionFor(0, ""), "dev");
});

test("empty and missing messages are safe", () => {
  for (const message of ["", "   \n  ", undefined, null]) {
    assert.deepEqual(parseCommit(message), { pr: null, title: "", body: "" });
    assert.equal(releaseFor(message), null);
  }
});

test("trailers and the squash separator stay out of the notes", () => {
  const parsed = parseCommit("Tidy Bills (#90)\n\n* Tidy Bills\n\n* Fix spacing\n\n---------\n\nCo-authored-by: Someone <someone@example.com>\nSigned-off-by: Someone <someone@example.com>");
  assert.equal(parsed.body, "* Tidy Bills\n\n* Fix spacing");
});

test("only real releases link to GitHub", () => {
  assert.equal(isRelease("v0.86"), true);
  assert.equal(isRelease("v0.100"), true);
  assert.equal(isRelease("v0.0-abc1234"), false);
  assert.equal(isRelease("v0.0"), false);
  assert.equal(isRelease("dev"), false);
  assert.equal(isRelease(""), false);
  assert.equal(releaseUrl("v0.86"), "https://github.com/jchugcodes/joehub/releases/tag/v0.86");
  assert.equal(releaseUrl("v0.0-abc1234"), "");
  assert.equal(releaseUrl("dev"), "");
});

test("the build reads Vercel's commit variables and falls back without them", () => {
  assert.deepEqual(buildVersion({ VERCEL_GIT_COMMIT_MESSAGE: SQUASH, VERCEL_GIT_COMMIT_SHA: "abcdef1234567" }), {
    NEXT_PUBLIC_JOEHUB_VERSION: "v0.91",
    NEXT_PUBLIC_JOEHUB_WHATS_NEW: "Add a quiet About section to Settings",
  });
  assert.deepEqual(buildVersion({ VERCEL_GIT_COMMIT_MESSAGE: MERGE, VERCEL_GIT_COMMIT_SHA: "abcdef1234567" }), {
    NEXT_PUBLIC_JOEHUB_VERSION: "v0.84",
    NEXT_PUBLIC_JOEHUB_WHATS_NEW: "Rename, note and tags on a transaction",
  });
  assert.deepEqual(buildVersion({ VERCEL_GIT_COMMIT_MESSAGE: "Work in progress on a branch", VERCEL_GIT_COMMIT_SHA: "abcdef1234567" }), {
    NEXT_PUBLIC_JOEHUB_VERSION: "v0.0-abcdef1",
    NEXT_PUBLIC_JOEHUB_WHATS_NEW: "Work in progress on a branch",
  });
  assert.deepEqual(buildVersion({ VERCEL_GIT_COMMIT_SHA: "abcdef1234567" }), {
    NEXT_PUBLIC_JOEHUB_VERSION: "v0.0-abcdef1",
    NEXT_PUBLIC_JOEHUB_WHATS_NEW: "",
  });
  assert.deepEqual(buildVersion({}), { NEXT_PUBLIC_JOEHUB_VERSION: "dev", NEXT_PUBLIC_JOEHUB_WHATS_NEW: "" });
});

test("the release is titled with the version and notes end with the pull request link", () => {
  assert.deepEqual(releaseFor(SQUASH), {
    tag: "v0.91",
    title: "v0.91 · Add a quiet About section to Settings",
    notes:
      "Settings now shows the version that is running and one line on what changed.\n\nEvery merge to main gets a release with these notes.\n\nPull request: https://github.com/jchugcodes/joehub/pull/91\n",
  });
  assert.deepEqual(releaseFor(MERGE), {
    tag: "v0.84",
    title: "v0.84 · Rename, note and tags on a transaction",
    notes: "Pull request: https://github.com/jchugcodes/joehub/pull/84\n",
  });
  assert.equal(releaseFor("Merge pull request #7 from someone/branch").title, "v0.7 · Pull request #7");
  assert.equal(releaseFor("Direct push to main"), null);
});

function runScript(message) {
  const dir = mkdtempSync(join(tmpdir(), "joehub-release-"));
  const notes = join(dir, "notes.md");
  const run = spawnSync(process.execPath, [SCRIPT, notes], { input: message, encoding: "utf8" });
  return { run, notes: existsSync(notes) ? readFileSync(notes, "utf8") : null };
}

test("the workflow script prints outputs for a pull request and nothing for a direct push", () => {
  const squash = runScript(`${SQUASH}\n`);
  assert.equal(squash.run.status, 0, squash.run.stderr);
  assert.equal(squash.run.stdout, "tag=v0.91\ntitle=v0.91 · Add a quiet About section to Settings\n");
  assert.equal(squash.notes, releaseFor(SQUASH).notes);

  const merge = runScript(MERGE);
  assert.equal(merge.run.status, 0, merge.run.stderr);
  assert.equal(merge.run.stdout, "tag=v0.84\ntitle=v0.84 · Rename, note and tags on a transaction\n");

  for (const message of ["Direct push to main\n", ""]) {
    const skipped = runScript(message);
    assert.equal(skipped.run.status, 0, skipped.run.stderr);
    assert.equal(skipped.run.stdout, "");
    assert.equal(skipped.notes, null);
  }

  const usage = spawnSync(process.execPath, [SCRIPT], { input: SQUASH, encoding: "utf8" });
  assert.equal(usage.status, 2);
});

test("Settings shows the stamped version and links only a real release", () => {
  const page = readFileSync(new URL("../app/more/settings/page.tsx", import.meta.url), "utf8");
  const config = readFileSync(new URL("../next.config.ts", import.meta.url), "utf8");
  assert.match(config, /\.\.\.buildVersion\(process\.env\)/);
  assert.match(page, /process\.env\.NEXT_PUBLIC_JOEHUB_VERSION/);
  assert.match(page, /process\.env\.NEXT_PUBLIC_JOEHUB_WHATS_NEW/);
  assert.match(page, /releaseUrl\(VERSION\)/);
});

test("the v1 release pull request and every later one are v1.N", () => {
  assert.equal(versionFor(V1_FROM_PR - 1, ""), `v0.${V1_FROM_PR - 1}`);
  assert.equal(versionFor(V1_FROM_PR, ""), `v1.${V1_FROM_PR}`);
  assert.equal(versionFor(V1_FROM_PR + 5, ""), `v1.${V1_FROM_PR + 5}`);
  assert.equal(isRelease(`v1.${V1_FROM_PR}`), true);
  assert.equal(isRelease("v1.0-abc1234"), false);
  assert.equal(isRelease("v2.1"), false);
  const release = releaseFor(`JoeHub v1 (#${V1_FROM_PR})\n\nFirst release.`);
  assert.equal(release.tag, `v1.${V1_FROM_PR}`);
  assert.equal(release.title, `v1.${V1_FROM_PR} · JoeHub v1`);
  assert.equal(releaseUrl(`v1.${V1_FROM_PR}`), `https://github.com/jchugcodes/joehub/releases/tag/v1.${V1_FROM_PR}`);
});
