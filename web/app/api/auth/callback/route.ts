import { NextResponse } from "next/server";
import { readAuthConfig } from "../../../../lib/auth-config.mjs";
import { publicOrigin } from "../../../../lib/client-ip.mjs";
import { completeOidc, OIDC_COOKIE, readOidcCookie } from "../../../../lib/oidc.mjs";
import { jsonResult, sessionCookie, signinError } from "../../../../lib/respond";
import { openCookie } from "../../../../lib/seal.mjs";
import { safeNext } from "../../../../lib/session-ttl.mjs";
import { newOwnerSession, seal } from "../../../../lib/sessions.mjs";
import { store } from "../../../../lib/store.mjs";

export const dynamic = "force-dynamic";

function sessionCookieValue(header: string | null) {
  for (const part of String(header || "").split(";")) {
    const eq = part.indexOf("=");
    if (eq !== -1 && part.slice(0, eq).trim() === "joehub_session") return part.slice(eq + 1).trim();
  }
  return "";
}

/** True when the browser is already signed in, as when iOS reopens an old callback link. */
async function alreadySignedIn(request: Request, secret: string) {
  try {
    const id = await openCookie(secret, sessionCookieValue(request.headers.get("cookie")));
    if (!id) return false;
    return Boolean(await store.getSession(id, Date.now()));
  } catch {
    return false;
  }
}

function clearTxn(response: NextResponse) {
  response.cookies.set(OIDC_COOKIE, "", { ...sessionCookie, maxAge: 0 });
  response.headers.set("cache-control", "no-store");
  return response;
}

export async function GET(request: Request) {
  const config = readAuthConfig(process.env);
  if (!config.ok || config.mode !== "oidc") {
    return jsonResult({ status: 503, body: { detail: "unavailable" } });
  }
  const origin = publicOrigin(request, process.env);
  if (!origin) return jsonResult({ status: 503, body: { detail: "unavailable" } });
  const url = new URL(request.url);
  let result;
  try {
    result = await completeOidc({
      code: url.searchParams.get("code"),
      state: url.searchParams.get("state"),
      browser: readOidcCookie(request.headers.get("cookie")),
      config,
      store,
      redirectUri: `${origin}/api/auth/callback`,
      now: Date.now(),
    });
  } catch {
    return clearTxn(signinError(origin, "down"));
  }
  if (result.status !== 200) {
    if (result.status === 401 && (await alreadySignedIn(request, config.secret || ""))) {
      return clearTxn(NextResponse.redirect(new URL("/", origin)));
    }
    return clearTxn(signinError(origin, result.status === 403 ? "owner" : "expired"));
  }
  try {
    const now = Date.now();
    const session = newOwnerSession(result.claims.sub, now);
    await store.putSession(session, now);
    const response = NextResponse.redirect(new URL(safeNext(result.txn && result.txn.next), origin));
    response.cookies.set("joehub_session", seal(config.secret, session.id), sessionCookie);
    return clearTxn(response);
  } catch {
    return clearTxn(signinError(origin, "down"));
  }
}
