/** Tells the console's rail whether anything waits in Approvals: a draft to approve, a reply, a blocker, or a sandbox request. */

import { getSessionUser } from "@/lib/auth/dal";
import { readSandboxApprovals } from "@/lib/server/sandbox/sandbox-approvals";
import { loadApprovalQueue } from "@/app/(console)/(workspace)/approvals/load-queue";
import { queueRows } from "@/app/(console)/(workspace)/approvals/queue";

const headers = { "Cache-Control": "private, no-store" };

/** `{ waiting }`: how many rows the Approvals page lists, across every campaign, with the blocked tasks past its first page. */
export async function GET() {
  const user = await getSessionUser();
  if (!user) return Response.json({ error: "Sign in to see what waits for you." }, { status: 401, headers });
  const [{ groups, blocked }, sandbox] = await Promise.all([loadApprovalQueue({}), readSandboxApprovals()]);
  const { drafts, blockers } = queueRows(groups, blocked.items);
  const asked = sandbox.items.filter((item) => item.state === "pending").length;
  return Response.json({ waiting: drafts.length + blockers.length + blocked.more + asked }, { headers });
}
