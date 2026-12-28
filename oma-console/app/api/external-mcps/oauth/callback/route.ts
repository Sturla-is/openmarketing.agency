import { getSessionUser } from "@/lib/auth/dal";
import { externalMcpCallbackResponse } from "@/lib/server/settings/external-mcp-http";

export function GET(request: Request) {
  return externalMcpCallbackResponse(request, getSessionUser);
}
