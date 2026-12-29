/** One approval's own link: the campaign's queue with that exact publication open for review. */

import { Suspense } from "react";

import { requireUser } from "@/lib/auth/dal";
import { readSandboxApprovals } from "@/lib/server/sandbox/sandbox-approvals";

import { ApprovalQueue } from "../../approval-queue";
import { loadApprovalQueue } from "../../load-queue";
import { BrandMarks } from "@/components/brand/brand-mark";
import "@/components/documents/workspace-document.css";
import "@/components/publications/native-preview.css";
import "@/components/publications/task-thread.css";
import { ApprovalsSkeleton } from "@/components/shell/page-skeletons";
import "../../approvals.css";
import "../../sandbox-requests.css";

export const metadata = { title: "Approval" };
type Props = { params: Promise<{ campaign: string; publication: string }>; searchParams: Promise<{ chat?: string | string[] }> };

async function Approval({ params, searchParams }: Props) {
  await requireUser();
  const { campaign, publication } = await params;
  const { chat } = await searchParams;
  const [{ groups, blocked, marks, error }, sandbox] = await Promise.all([loadApprovalQueue({ campaign, publication }), readSandboxApprovals()]);
  return <BrandMarks marks={marks}>
    <ApprovalQueue groups={groups} campaign={campaign} error={error} blocked={blocked}
      initial={{ campaignId: campaign, publicationId: publication, page: true }} chat={typeof chat === "string"} sandbox={sandbox} />
  </BrandMarks>;
}

export default function ApprovalPage(props: Props) {
  return <Suspense fallback={<ApprovalsSkeleton label="Loading approval…" />}><Approval {...props} /></Suspense>;
}
