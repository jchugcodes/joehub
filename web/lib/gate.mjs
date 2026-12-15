import { devPagesOpen, productionLike, readAuthConfig } from "./auth-config.mjs";
import { isGatedPath, productionNav, TASKS_PATH } from "./live-pages.mjs";
import { readKeyPrefix } from "./keys.mjs";
import { openCookie } from "./seal.mjs";
import { renewed, safeNext, shouldRenew } from "./session-ttl.mjs";
import { createUpstashStore, StoreError } from "./store-upstash.mjs";

export const SIGNIN_PATH = "/signin";
const PUBLIC = new Set(["/api/health", "/api/auth/login", "/api/auth/callback", "/api/session/login", SIGNIN_PATH]);

let upstash;

function storeFor(env) {
  const prefix = readKeyPrefix(env);
  if (!prefix.ok) return null;
  if (!env.UPSTASH_REDIS_REST_URL || !env.UPSTASH_REDIS_REST_TOKEN) return null;
  if (!upstash) {
    upstash = createUpstashStore({
      url: env.UPSTASH_REDIS_REST_URL,
      token: env.UPSTASH_REDIS_REST_TOKEN,
      prefix: prefix.prefix,
    });
  }
  return upstash;
}

/** A page without a session goes to the sign-in page, which brings you back here after. */
export function signinLocation(url) {
  const next = safeNext(`${url.pathname}${url.search}`);
  return next === "/" ? SIGNIN_PATH : `${SIGNIN_PATH}?next=${encodeURIComponent(next)}`;
}

function denied(url) {
  if (url.pathname.startsWith("/api/")) return { type: "json", status: 401, body: { detail: "authentication required" } };
  return { type: "redirect", location: signinLocation(url) };
}

function unavailable(pathname) {
  if (pathname.startsWith("/api/")) return { type: "json", status: 503, body: { detail: "unavailable" } };
  return { type: "json", status: 503, body: { detail: "unavailable" } };
}

export async function decide(request, env, now) {
  const url = new URL(request.url);
  const pathname = url.pathname;
  if (pathname === "/api/health") return { type: "next" };
  // Ingest authenticates with a bearer token. Skip the session cookie and the Upstash session read.
  if (pathname === "/api/ingest" || pathname.startsWith("/api/ingest/")) return { type: "next" };
  // The connector (MA) authenticates with the same role tokens.
  if (pathname === "/api/mcp" || pathname.startsWith("/api/mcp/")) return { type: "next" };
  // NR: a bot reads and writes the bot tables with a bearer token, checked by the route. Without one, the session applies.
  if (pathname.startsWith("/api/records/") && /^Bearer\s+\S/i.test(String(request.headers.get("authorization") || "").trim())) {
    return { type: "next" };
  }
  if (productionNav(env) && pathname !== SIGNIN_PATH && !pathname.startsWith("/api/") && isGatedPath(pathname)) {
    return { type: "redirect", location: TASKS_PATH };
  }
  const config = readAuthConfig(env);
  if (!config.ok) return unavailable(pathname);
  if (PUBLIC.has(pathname)) return { type: "next" };
  if (!productionLike(env)) {
    if (!pathname.startsWith("/api/") && devPagesOpen(env)) return { type: "next" };
    if (!pathname.startsWith("/api/")) return denied(url);
    const cookie = cookieValue(request);
    if (!cookie) return denied(url);
    return { type: "next" };
  }
  const cookie = cookieValue(request);
  const sessionId = await openCookie(config.secret, cookie);
  if (!sessionId) return denied(url);
  const store = storeFor(env);
  if (!store) return unavailable(pathname);
  try {
    const session = await store.getSession(sessionId, now);
    if (!session) return denied(url);
    if (!shouldRenew(session, now)) return { type: "next" };
    try {
      await store.putSession(renewed(session, now), now);
    } catch {
      // A failed renewal leaves the session as it was. The next request tries again.
      return { type: "next" };
    }
    return { type: "next", refresh: cookie };
  } catch (error) {
    if (error instanceof StoreError || error) return unavailable(pathname);
    return unavailable(pathname);
  }
}

function cookieValue(request) {
  const raw = request.headers.get("cookie") || "";
  for (const part of raw.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === "joehub_session") return part.slice(eq + 1).trim();
  }
  return "";
}
