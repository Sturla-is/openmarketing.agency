/** Loads each accessible campaign’s publication previews and every board's blocked tasks for the approvals queue. */

import { Suspense } from "react";

import { BrandMarks } from "@/components/brand/brand-mark";
import { requireUser } from "@/lib/auth/dal";
import { readOpenStep } from "@/lib/server/onboarding/first-session";
import { readSandboxApprovals } from "@/lib/server/sandbox/sandbox-approvals";

import { ApprovalQueue } from "./approval-queue";
import { loadApprovalQueue } from "./load-queue";
import { queueRows } from "./queue";
import "@/components/campaigns/app-login.css";
import "@/components/documents/workspace-document.css";
import "@/components/publications/native-preview.css";
import "@/components/apps/apps-manager.css";
import "@/components/publications/block-questions-form.css";
import "@/components/publications/task-thread.css";
import { ApprovalsSkeleton } from "@/components/shell/page-skeletons";
import "./approvals.css";
import "./sandbox-requests.css";

export const metadata = { title: "Approvals" };
type Search = "campaign" | "before" | "task" | "publication" | "chat";
type Props = { searchParams: Promise<Partial<Record<Search, string | string[]>>> };

async function Queue({ searchParams }: Props) {
  const user = await requireUser();
  const { campaign, before, task, publication, chat } = await searchParams;
  const selection = typeof campaign === "string" ? campaign : undefined;
  const cursor = selection && typeof before === "string" && /^[1-9][0-9]{0,15}$/.test(before) ? Number(before) : undefined;
  const [campaignId, publicationId] = typeof publication === "string" ? publication.split("/") : [];
  const linked = campaignId && publicationId ? { campaignId, publicationId } : undefined;
  const [{ groups, blocked, appLogins, marks, error }, sandbox] = await Promise.all([
    loadApprovalQueue(linked ? { campaign: linked.campaignId, publication: linked.publicationId } : { campaign: selection, before: cursor }),
    readSandboxApprovals(),
  ]);
  // Only an empty queue points back to the first session's open step, so only it reads where the person is.
  const { drafts, blockers } = queueRows(groups, blocked.items);
  const step = !error && !drafts.length && !blockers.length ? await readOpenStep(user.id) : null;
  return <BrandMarks marks={marks}>
    <ApprovalQueue groups={groups} campaign={selection} error={error} blocked={blocked} appLogins={appLogins}
      initial={linked} focusTask={typeof task === "string" ? task : undefined} chat={typeof chat === "string"} step={step} sandbox={sandbox} />
  </BrandMarks>;
}

export default function ApprovalsPage(props: Props) {
  return <Suspense fallback={<ApprovalsSkeleton />}><Queue {...props} /></Suspense>;
}
