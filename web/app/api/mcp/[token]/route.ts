import { mcpMethodNotAllowed, mcpPost } from "../../../../lib/mcp-route";

export const dynamic = "force-dynamic";

// Fallback for connector screens that take only a URL: /api/mcp/<token>. Prefer the Authorization header.
export async function POST(request: Request, context: { params: Promise<{ token: string }> }) {
  const { token } = await context.params;
  return mcpPost(request, token);
}

export async function GET() {
  return mcpMethodNotAllowed();
}

export async function DELETE() {
  return mcpMethodNotAllowed();
}
