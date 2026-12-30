/** Returns what OMA did for the signed-in campaign through the private workspace API; null from an older agent. */

import { getSessionUser } from "@/lib/auth/dal";
import { readCampaignWork } from "@/lib/server/results/campaign-work";
import { workspaceId, WorkspaceRequestError } from "@/lib/server/agent/agent-workspace";
import { plain } from "@/lib/server/desktop/plain";

type Context = RouteContext<"/api/campaigns/[id]/work">;
const headers = { "Cache-Control": "private, no-store" };

function errorResponse(error: string, status: number) {
  return Response.json({ error }, { status, headers });
}

export async function GET(_request: Request, { params }: Context) {
  if (!await getSessionUser()) return errorResponse("Sign in to view campaign results.", 401);
  const { id } = await params;
  if (!workspaceId.safeParse(id).success) return errorResponse("Campaign not found.", 404);
  try {
    return Response.json(await readCampaignWork(id), { headers });
  } catch (error) {
    if (error instanceof WorkspaceRequestError) return errorResponse(error.message, error.status);
    return errorResponse(plain("Campaign results are unavailable. Check that oma-agent is running.", error), 503);
  }
}
