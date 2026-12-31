/** Searches the agent's integration catalog for tools a campaign can add. */

import { getSessionUser } from "@/lib/auth/dal";
import { searchCampaignIntegrations, WorkspaceRequestError } from "@/lib/server/agent/agent-workspace";
import { plain } from "@/lib/server/desktop/plain";

const headers = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  if (!await getSessionUser()) return Response.json({ error: "Sign in to search tools." }, { status: 401, headers });
  const params = new URL(request.url).searchParams;
  const query = params.get("q") ?? "";
  if (query.length > 100) return Response.json({ error: "Enter a shorter tool search." }, { status: 422, headers });
  try {
    return Response.json(await searchCampaignIntegrations(query, params.get("instant") === "1"), { headers });
  } catch (error) {
    // An oma-agent from before catalog search rejects the query (404) or returns the bare list (502).
    const outdated = error instanceof WorkspaceRequestError && [404, 502].includes(error.status);
    const known = error instanceof WorkspaceRequestError && [422, 429].includes(error.status);
    return Response.json({
      error: known ? error.message : outdated ? plain("Restart or update oma-agent to search the tool catalog.")
        : plain("Couldn’t search tools. Check that oma-agent is running.", error),
    }, { status: known ? error.status : 503, headers });
  }
}
