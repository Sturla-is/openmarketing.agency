/** Loads the authenticated campaign agent record and its saved profile document. */

import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";

import { AgentProfileDetail } from "@/components/campaigns/agent-profile-detail";
import { requireUser } from "@/lib/auth/dal";
import { loadAgentProfile, workspaceId } from "@/lib/server/agent/agent-workspace";
import { loadPageWorkspace } from "@/lib/server/agent/page-workspace";
import "@/components/documents/workspace-record-detail.css";
import "@/components/documents/workspace-document.css";
import { AgentProfileSkeleton } from "@/components/shell/page-skeletons";
import { Problem } from "@/components/shell/still-starting";

type Props = { params: Promise<{ id: string }> };

export const metadata = { title: "Agent profile" };

export default function AgentPage(props: Props) {
  return <Suspense fallback={<AgentProfileSkeleton />}><AgentProfile {...props} /></Suspense>;
}

async function AgentProfile({ params }: Props) {
  const { id } = await params;
  if (!workspaceId.safeParse(id).success) notFound();
  await requireUser();
  const { records, error } = await loadPageWorkspace();
  const agent = records?.agents.find((item) => item.id === id);
  if (!agent) {
    if (!error) notFound();
    return (
      <div className="agent-playbook-page record-detail">
        <Link className="back-link" href="/campaigns"><ArrowLeft size={14} aria-hidden="true" /> Campaigns</Link>
        <header className="record-heading">
          <div>
            <h1>Agent profile unavailable</h1>
            <Problem error={error}><p className="form-error" role="alert">{error}</p></Problem>
          </div>
        </header>
      </div>
    );
  }

  const campaign = records?.campaigns.find((item) => item.id === agent.campaignId);
  const result = await loadAgentProfile(id);
  return <AgentProfileDetail agent={agent} campaign={campaign} {...result} />;
}
