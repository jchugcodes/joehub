/** How long a sign-in lasts, and how often use pushes it forward.
 *  Kept free of node: imports so the edge middleware can load it. */
export const SESSION_TTL_MS = 180 * 24 * 60 * 60 * 1000;
export const RENEW_EVERY_MS = 24 * 60 * 60 * 1000;

export const SESSION_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: "lax",
  path: "/",
  maxAge: Math.floor(SESSION_TTL_MS / 1000),
};

/** A live session renews at most once a day, so most requests write nothing. */
export function shouldRenew(session, now) {
  if (!session || session.revoked || now >= session.expiresAt) return false;
  return session.expiresAt - now <= SESSION_TTL_MS - RENEW_EVERY_MS;
}

export function renewed(session, now) {
  return { ...session, expiresAt: now + SESSION_TTL_MS };
}

/** Only a same-origin page path may be a post-sign-in destination. */
export function safeNext(value) {
  const next = String(value || "");
  if (!next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return "/";
  if (next === "/signin" || next.startsWith("/signin?") || next.startsWith("/api/")) return "/";
  if (/[\u0000-\u001f]/.test(next) || next.length > 512) return "/";
  return next;
}
