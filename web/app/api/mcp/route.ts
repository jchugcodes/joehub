import { mcpMethodNotAllowed, mcpPost } from "../../../lib/mcp-route";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  return mcpPost(request);
}

export async function GET() {
  return mcpMethodNotAllowed();
}

export async function DELETE() {
  return mcpMethodNotAllowed();
}
