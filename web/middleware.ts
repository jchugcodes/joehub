import { NextResponse } from "next/server";
import { decide } from "./lib/gate.mjs";
import { SESSION_COOKIE_OPTIONS } from "./lib/session-ttl.mjs";

export async function middleware(request: Request) {
  const decision = await decide(request, process.env, Date.now());
  if (decision.type === "next") {
    const response = NextResponse.next();
    // Use pushes the sign-in forward, so a phone that opens joehub now and then stays signed in.
    if ("refresh" in decision && typeof decision.refresh === "string" && decision.refresh) {
      response.cookies.set("joehub_session", decision.refresh, { ...SESSION_COOKIE_OPTIONS, sameSite: "lax" });
    }
    return response;
  }
  if (decision.type === "redirect" && "location" in decision && typeof decision.location === "string") {
    return NextResponse.redirect(new URL(decision.location, request.url));
  }
  const status = "status" in decision && typeof decision.status === "number" ? decision.status : 503;
  const body = "body" in decision ? decision.body : { detail: "unavailable" };
  return NextResponse.json(body, { status, headers: { "cache-control": "no-store" } });
}

// Icons and the manifest are public and skip the gate: browsers fetch the manifest without cookies,
// and in production the gate would otherwise send them to /tasks. Each exclusion is anchored to an
// exact file name (the `$`), so a path that only starts like one, such as /icon.svg.html or
// /brand/icon-192.png/x, still goes through the gate. tests/brand.test.mjs probes crafted paths.
export const config = {
  matcher: [
    "/((?!_next/static/|_next/image$|(?:favicon\\.ico|icon\\.svg|apple-icon\\.png|manifest\\.webmanifest)$|brand/(?:icon|maskable)-(?:192|512)\\.png$).*)",
  ],
};
