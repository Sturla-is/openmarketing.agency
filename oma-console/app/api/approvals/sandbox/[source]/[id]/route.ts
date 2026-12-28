/** The signed-in owner's answer to one request from the session sandbox. */

import { getSessionUser } from "@/lib/auth/dal";
import { sandboxAnswerResponse } from "@/lib/server/sandbox/sandbox-approvals";

export async function POST(request: Request, { params }: RouteContext<"/api/approvals/sandbox/[source]/[id]">) {
  const { source, id } = await params;
  return sandboxAnswerResponse(request, source, id, getSessionUser);
}
