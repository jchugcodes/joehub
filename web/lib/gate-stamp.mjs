import { seal } from "./seal.mjs";

/**
 * GF: the sign-in gate (middleware) has already looked the session up in Upstash by the time a request reaches a route.
 * For the version endpoints only, it passes that result on as a stamp, so the route does not look the session up a
 * second time. The stamp is an HMAC of the session id and the current minute under the session secret, so a client
 * can't make one; middleware also removes any such header a client sends. A route that finds no valid stamp does its
 * own full check, exactly as before.
 */
export const GATE_HEADER = "x-joehub-gate";
const MINUTE = 60_000;

async function stampFor(secret, sessionId, at) {
  const sealed = await seal(secret, `${sessionId}:gate:${Math.floor(at / MINUTE)}`);
  return sealed.slice(sealed.lastIndexOf(".") + 1);
}

export function gateStamp(secret, sessionId, now) {
  return stampFor(secret, sessionId, now);
}

function same(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** True when the stamp was made by the gate for this session id in this minute or the one before. */
export async function gateVerified(secret, sessionId, stamp, now) {
  if (!secret || !sessionId || !stamp) return false;
  for (const back of [0, 1]) {
    if (same(await stampFor(secret, sessionId, now - back * MINUTE), stamp)) return true;
  }
  return false;
}
