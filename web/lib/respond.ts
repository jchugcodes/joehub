import { NextResponse } from "next/server";
import { clientIp as peerAddress } from "./client-ip.mjs";
import { SESSION_COOKIE_OPTIONS } from "./session-ttl.mjs";
import { signinHref } from "./signin.mjs";

export const sessionCookie = {
  httpOnly: true,
  secure: true,
  sameSite: "lax" as const,
  path: "/",
  maxAge: SESSION_COOKIE_OPTIONS.maxAge,
};

export function clientIp(
  request: Request,
  env: Record<string, string | undefined> = process.env,
  peer = "direct",
): string {
  return peerAddress(request, env, peer);
}

export function jsonResult(result: {
  status: number;
  body: unknown;
  cookie?: string;
  clearCookie?: boolean;
}) {
  const response = NextResponse.json(result.body, {
    status: result.status,
    headers: { "cache-control": "no-store" },
  });
  if (result.cookie) response.cookies.set("joehub_session", result.cookie, sessionCookie);
  if (result.clearCookie) {
    response.cookies.set("joehub_session", "", { ...sessionCookie, maxAge: 0 });
  }
  return response;
}

/** Send a failed sign-in to the sign-in page with a plain reason, never a JSON dead end. */
export function signinError(origin: string, error: string, next?: string | null) {
  const response = NextResponse.redirect(new URL(signinHref(error, next), origin));
  response.headers.set("cache-control", "no-store");
  return response;
}
