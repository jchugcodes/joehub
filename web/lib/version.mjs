/**
 * Versions come from the commit that produced the deploy.
 * A merge to main makes a commit that names its pull request, either as a
 * squash title "Title (#86)" or as "Merge pull request #86 from owner/branch".
 * That number is the version: v0.86 before JoeHub 1.0, v1.169 from the v1
 * release on. The Next build (next.config.ts) and the
 * release workflow (.github/workflows/release.yml via scripts/release-info.mjs)
 * both read the commit message through this module, so they always agree.
 */

export const REPO_URL = "https://github.com/jchugcodes/joehub";

// The pull request that released JoeHub 1.0. It and every later one are v1.N;
// earlier ones keep their v0.N tags.
export const V1_FROM_PR = 169;

const SQUASH = /^(.*?)\s*\(#(\d+)\)\s*$/;
const MERGE = /^Merge pull request #(\d+) from \S+/;
// Git trailers and GitHub's squash separator are not release notes.
const TRAILER = /^(co-authored-by|signed-off-by|claude-session):/i;
const SEPARATOR = /^-{3,}$/;

function cleanBody(lines) {
  return lines
    .filter((line) => !TRAILER.test(line.trim()) && !SEPARATOR.test(line.trim()))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Split a commit message into its pull request number, a plain title, and the body.
 * pr is null when the commit does not come from a pull request (a direct push).
 */
export function parseCommit(message) {
  const lines = String(message ?? "").replace(/\r\n?/g, "\n").trim().split("\n");
  const subject = (lines[0] ?? "").trim();
  const rest = lines.slice(1);
  const squash = subject.match(SQUASH);
  if (squash && squash[1]) {
    return { pr: Number(squash[2]), title: squash[1].trim(), body: cleanBody(rest) };
  }
  const merge = subject.match(MERGE);
  if (merge) {
    // GitHub puts the pull request title on the first line of a merge commit's body.
    const at = rest.findIndex((line) => line.trim() !== "");
    const title = at === -1 ? "" : rest[at].trim();
    return { pr: Number(merge[1]), title, body: cleanBody(at === -1 ? [] : rest.slice(at + 1)) };
  }
  return { pr: null, title: subject, body: cleanBody(rest) };
}

/** "v0.86" for pull request 86, "v1.169" from the v1 release on, "v0.0-<short sha>" for a direct push, "dev" with neither. */
export function versionFor(pr, sha) {
  if (pr != null && pr > 0) return `v${pr >= V1_FROM_PR ? 1 : 0}.${pr}`;
  const short = String(sha ?? "").trim().slice(0, 7);
  return short ? `v0.0-${short}` : "dev";
}

/** A version the release workflow tags. The fallbacks have no release. */
export function isRelease(version) {
  return /^v[01]\.[1-9]\d*$/.test(String(version ?? ""));
}

export function releaseUrl(version) {
  return isRelease(version) ? `${REPO_URL}/releases/tag/${version}` : "";
}

export function pullUrl(pr) {
  return `${REPO_URL}/pull/${pr}`;
}

/**
 * The build-time values for next.config.ts. Vercel sets VERCEL_GIT_COMMIT_MESSAGE
 * and VERCEL_GIT_COMMIT_SHA on Git deploys. Local dev and CI have neither, so the
 * version reads "dev" and there is no "What's new".
 */
export function buildVersion(env = process.env) {
  const { pr, title } = parseCommit(env.VERCEL_GIT_COMMIT_MESSAGE);
  return {
    NEXT_PUBLIC_JOEHUB_VERSION: versionFor(pr, env.VERCEL_GIT_COMMIT_SHA),
    NEXT_PUBLIC_JOEHUB_WHATS_NEW: title,
  };
}

/**
 * What the release workflow creates for a commit on main, or null to skip.
 * Notes are the commit body in plain words, then a link to the pull request.
 */
export function releaseFor(message) {
  const { pr, title, body } = parseCommit(message);
  if (pr == null || pr <= 0) return null;
  const version = versionFor(pr, "");
  const heading = title || `Pull request #${pr}`;
  const link = `Pull request: ${pullUrl(pr)}`;
  return {
    tag: version,
    title: `${version} · ${heading}`,
    notes: body ? `${body}\n\n${link}\n` : `${link}\n`,
  };
}
