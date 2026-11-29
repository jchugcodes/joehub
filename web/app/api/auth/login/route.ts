import { NextResponse } from "next/server";
import { readAuthConfig } from "../../../../lib/auth-config.mjs";
import { publicOrigin, clientIp } from "../../../../lib/client-ip.mjs";
import { beginOidc, OIDC_COOKIE, OIDC_TTL_MS } from "../../../../lib/oidc.mjs";
import { jsonResult, signinError } from "../../../../lib/respond";
import { loginLimiter, store } from "../../../../lib/store.mjs";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const config = readAuthConfig(process.env);
  if (!config.ok || config.mode !== "oidc") {
    return jsonResult({ status: 503, body: { detail: "unavailable" } });
  }
  const origin = publicOrigin(request, process.env);
  if (!origin) return jsonResult({ status: 503, body: { detail: "unavailable" } });
  const url = new URL(request.url);
  const next = url.searchParams.get("next") || "/";
  try {
    if (!(await loginLimiter.allow(clientIp(request, process.env), Date.now()))) {
      return signinError(origin, "busy", next);
    }
  } catch {
    return signinError(origin, "down", next);
  }
  try {
    const started = await beginOidc(config, store, `${origin}/api/auth/callback`, Date.now(), fetch, {
      next,
      pick: url.searchParams.get("pick") === "1",
    });
    const response = NextResponse.redirect(started.url);
    response.cookies.set(OIDC_COOKIE, started.browser, {
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      path: "/",
      maxAge: Math.floor(OIDC_TTL_MS / 1000),
    });
    response.headers.set("cache-control", "no-store");
    return response;
  } catch {
    return signinError(origin, "down", next);
  }
}
