/**
 * The step before a campaign first starts: connect every tool the campaign needs, or remove the ones it shouldn't use,
 * and give it the test account for the product when it opens one. Once that's done, or once the campaign has started (running or paused), it goes on to the campaign, which
 * connects tools from its Setup tab.
 */

import { Suspense } from "react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { changeCampaignRunAction, composioSignInAction, saveBadgeChoiceAction, saveCampaignIntegrationConnectionAction, updateAppLoginAction, updateCampaignToolAction } from "@/app/actions/workspace";
import { CampaignConnect } from "@/components/campaigns/campaign-connect";
import { needsAppLogin, needsBadgeChoice, unconnectedTools } from "@/lib/campaigns/campaign-tools-view";
import { campaignSetupPath } from "@/lib/shared/console-links";
import { requireUser } from "@/lib/auth/dal";
import {
  refreshCampaignToolConnections, workspaceId, type CampaignToolConnections,
} from "@/lib/server/agent/agent-workspace";
import { loadPageWorkspace } from "@/lib/server/agent/page-workspace";
import "@/components/campaigns/app-login.css";
import "@/components/campaigns/badge-choice.css";
import "@/components/campaigns/composio-wallet-note.css";
import "@/components/campaigns/tool-account.css";
import { ConnectSkeleton } from "@/components/shell/page-skeletons";
import { Problem } from "@/components/shell/still-starting";
import "./connect.css";

type Props = { params: Promise<{ id: string }> };

export default function Page(props: Props) {
  return <Suspense fallback={<ConnectSkeleton />}><Connect {...props} /></Suspense>;
}

async function Connect({ params }: Props) {
  const { id } = await params;
  if (!workspaceId.safeParse(id).success) notFound();
  await requireUser();
  const { records, error } = await loadPageWorkspace();
  const campaign = records?.campaigns.find((item) => item.id === id);
  if (!campaign) {
    if (!error) notFound();
    return (
      <div className="cnx-page">
        <header className="cnx-top"><Link href="/campaigns">Back to campaigns</Link></header>
        <main className="cnx-main"><Problem error={error}><p className="cnx-problem" role="alert">{error}</p></Problem></main>
      </div>
    );
  }
  if (campaign.installationState === "installed") redirect(`/campaigns/${id}`);
  if (campaign.setup) redirect(campaignSetupPath(id));
  let tools: CampaignToolConnections | undefined;
  try {
    tools = await refreshCampaignToolConnections(id);
  } catch {
    // The page checks again in the browser, and offers a retry if the agent can't answer.
  }
  if (tools && !unconnectedTools(tools).length && !needsAppLogin(campaign.appLogin) && !needsBadgeChoice(campaign.configuration)) {
    redirect(`/campaigns/${id}`);
  }
  // A campaign that lists on badge directories asks once how badges go; the card stays, ticked, once it is answered.
  const configuration = campaign.configuration;
  const badges = configuration?.asksBadges ? { mode: configuration.mode ?? "approve", chosen: configuration.badges ?? null } : undefined;

  return (
    <CampaignConnect key={id} initial={tools} appLogin={campaign.appLogin} updateAppLogin={updateAppLoginAction}
      badges={badges} saveBadges={saveBadgeChoiceAction}
      campaign={{
        id, name: campaign.name, revision: campaign.configuration?.revision,
        // A started campaign went on to its page above.
        installed: false, running: false,
      }}
      save={saveCampaignIntegrationConnectionAction} signIn={composioSignInAction} remove={updateCampaignToolAction} startRun={changeCampaignRunAction} />
  );
}
