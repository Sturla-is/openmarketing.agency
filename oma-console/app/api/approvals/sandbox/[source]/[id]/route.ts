/** The signed-in owner's answer to one request from the session sandbox. */

import { getSessionUser } from "@/lib/auth/dal";
import { sandboxAnswerResponse } from "@/lib/server/sandbox/sandbox-approvals";
import { countChange, hostRequestAnswered } from "@/lib/server/settings/settings-events";

export async function POST(request: Request, { params }: RouteContext<"/api/approvals/sandbox/[source]/[id]">) {
  const { source, id } = await params;
  const respond = (asked: Request) => sandboxAnswerResponse(asked, source, id, getSessionUser);
  // The agent counts the answers it takes itself; the host's go past it.
  return source === "host" ? countChange(request, respond, hostRequestAnswered) : respond(request);
}
