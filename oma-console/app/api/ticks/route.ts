/** The checks the owner ticks in their own browser: how each one stands, OMA's page made ready, and the code of a tick. */

import { getSessionUser } from "@/lib/auth/dal";
import { readTicks, updateTick } from "@/lib/server/agent/agent-ticks";
import { WorkspaceRequestError } from "@/lib/server/agent/agent-workspace";
import { sameOriginPost } from "@/lib/server/shared/http";

const headers = { "Cache-Control": "private, no-store" };

function failure(error: unknown) {
  const known = error instanceof WorkspaceRequestError;
  return Response.json({ error: known ? error.message : "Couldn’t reach OMA. Try again." }, { status: known ? error.status : 503, headers });
}

export async function GET() {
  if (!await getSessionUser()) return Response.json({ error: "Sign in to see what waits for you." }, { status: 401, headers });
  try {
    return Response.json({ ticks: await readTicks() }, { headers });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: Request) {
  if (!sameOriginPost(request)) return Response.json({ error: "Use Send to OMA from the Console." }, { status: 403, headers });
  if (!await getSessionUser()) return Response.json({ error: "Sign in to OMA in this browser, then press Send to OMA again." }, { status: 401, headers });
  const input: unknown = await request.json().catch(() => null);
  try {
    return Response.json({ tick: await updateTick(input) }, { headers });
  } catch (error) {
    return failure(error);
  }
}
