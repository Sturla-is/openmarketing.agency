/** One saved account's password, for the signed-in owner. Never counted in analytics and never an MCP tool. */

import { getSessionUser } from "@/lib/auth/dal";
import { revealPasswordResponse } from "@/lib/server/settings/saved-accounts";

export async function POST(request: Request, context: RouteContext<"/api/settings/passwords/[id]">) {
  return revealPasswordResponse(request, (await context.params).id, getSessionUser);
}
