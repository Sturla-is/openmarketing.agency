import type { CampaignPublication } from "@/lib/server/publications/agent-publications";

const submissions = new Set(["directory-listing", "product-launch"]);

/** Whether a reviewer can edit this draft's copy: anything awaiting approval that has copy of its own to edit. */
export function canEditCopy(item: Pick<CampaignPublication, "status" | "kind" | "content" | "delivery">) {
  // One the owner posts themselves can still be corrected after approval, until they post it.
  const open = item.status === "pending_approval" || (item.status === "approved" && item.delivery === "person");
  return open && (!submissions.has(item.kind) || Boolean(item.content.text.trim()));
}
