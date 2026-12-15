import { NextResponse } from "next/server";
import { handleMcp } from "./mcp.mjs";
import { store } from "./store.mjs";

// Shared by /api/mcp (token in the Authorization header) and /api/mcp/<token> (token in the path).
// Nothing here logs the request URL or headers, so the token is never written out by the app.
export async function mcpPost(request: Request, pathToken = ""): Promise<Response> {
  const rawBody = await request.text();
  let result: { status: number; body: unknown; retryAfter?: number };
  try {
    result = await handleMcp({ rawBody, headers: request.headers, pathToken, env: process.env, now: Date.now(), financeStore: store });
  } catch {
    result = { status: 503, body: { jsonrpc: "2.0", id: null, error: { code: -32603, message: "unavailable" } } };
  }
  const headers: Record<string, string> = { "cache-control": "no-store" };
  if (typeof result.retryAfter === "number" && result.retryAfter > 0) headers["retry-after"] = String(result.retryAfter);
  if (result.body == null) return new Response(null, { status: result.status, headers });
  return NextResponse.json(result.body, { status: result.status, headers });
}

export function mcpMethodNotAllowed(): Response {
  return new Response(null, { status: 405, headers: { allow: "POST", "cache-control": "no-store" } });
}
