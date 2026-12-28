import { getSessionUser } from "@/lib/auth/dal";
import { externalMcpResponse } from "@/lib/server/settings/external-mcp-http";

export function GET(request: Request) {
  return externalMcpResponse(request, getSessionUser);
}

export function POST(request: Request) {
  return externalMcpResponse(request, getSessionUser);
}
