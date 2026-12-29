import { getSessionUser } from "@/lib/auth/dal";
import { defaultAgentToolsResponse } from "@/lib/server/settings/default-agent-tools-http";

async function handle(request: Request) {
  return defaultAgentToolsResponse(request, getSessionUser);
}

export { handle as GET, handle as POST };
