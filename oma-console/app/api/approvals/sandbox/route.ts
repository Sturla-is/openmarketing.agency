/** What agents ask the owner from the session sandbox, for the Approvals page to keep up to date. */

import { getSessionUser } from "@/lib/auth/dal";
import { sandboxApprovalsResponse } from "@/lib/server/sandbox/sandbox-approvals";

export function GET(request: Request) {
  return sandboxApprovalsResponse(request, getSessionUser);
}
