import type { Metadata } from "next";
import { after } from "next/server";
import { Suspense } from "react";

import { changeCampaignRunAction } from "@/app/actions/workspace";
import { CampaignLibrary } from "@/components/campaigns/campaign-library";
import { roleLabel } from "@/components/design-system";
import { campaignAgentIds, campaignLifecycleLabel } from "@/components/documents/workspace-records";
import { requireUser } from "@/lib/auth/dal";
import { agentRole } from "@/lib/onboarding/onboarding-progress";
import { loadPublicationCalendar } from "@/lib/server/publications/agent-publications";
import { readCampaignLines } from "@/lib/server/campaigns/campaign-lines";
import { readCampaignKanbanStatus, readCampaignToolConnections } from "@/lib/server/agent/agent-workspace";
import { startMissingDashboards } from "@/lib/server/results/analytics";
import { isProjectSetupComplete, readProjectSetup } from "@/lib/server/onboarding/project-setup";
import { loadPageWorkspace } from "@/lib/server/agent/page-workspace";
import { campaignChannels } from "@/lib/brand/platform-look";
import "@/components/campaigns/campaign-pages.css";
import "@/components/documents/workspace-document.css";
import { CampaignsSkeleton } from "@/components/shell/page-skeletons";
import "./campaigns.css";

export const metadata: Metadata = { title: "Campaigns" };

const day = 24 * 60 * 60 * 1000;

/**
 * What each campaign works with: every tool it uses, as its Tools tab lists them, and the networks its posts and
 * replies from a month ago to a month ahead went to that aren't among those tools. And whether one of them waits for
 * the owner: to approve, or because it got stuck.
 */
async function loadTools(ids: string[]) {
  const now = Date.now();
  const [calendar, tools] = await Promise.all([
    loadPublicationCalendar({ start: new Date(now - 30 * day).toISOString(), end: new Date(now + 30 * day).toISOString() })
      .catch(() => ({ publications: [] })),
    Promise.all(ids.map((id) => readCampaignToolConnections(id).then(
      ({ integrations }) => integrations?.map(({ id: tool, name, composio }) => ({ id: tool, name, composio })) ?? [], () => [],
    ))),
  ]);
  const published = Map.groupBy(calendar.publications, ({ campaignId }) => campaignId);
  return new Map(ids.map((id, index) => {
    const own = published.get(id) ?? [];
    return [id, {
      tools: tools[index], channels: campaignChannels(tools[index].map(({ id: tool }) => tool), own),
      waits: own.some(({ status, deliveryState }) => status === "pending_approval" || deliveryState === "blocked"),
    }];
  }));
}

export default function CampaignsPage() {
  return (
    <Suspense fallback={<CampaignsSkeleton />}>
      <Campaigns />
    </Suspense>
  );
}

async function Campaigns() {
  const user = await requireUser();
  const project = readProjectSetup(user.id);
  const { records, error } = await loadPageWorkspace();
  // A started campaign's dashboard is designed as soon as its plan exists, before the owner opens Results.
  if (records) {
    const started = records.campaigns.filter((campaign) => campaign.installationState === "installed").map((campaign) => campaign.id);
    after(() => startMissingDashboards(user.id, started));
  }
  const toolsOf = records?.campaigns.length ? await loadTools(records.campaigns.map(({ id }) => id)) : undefined;
  const saved = records && await Promise.all(records.campaigns.map(async (campaign) => {
    const playbook = records.playbooks.find((item) => item.id === campaign.playbookId);
    const brand = records.brands.find((item) => item.id === playbook?.brandId);
    const agentIds = campaignAgentIds(records, campaign);
    // The crew as onboarding's plan shows it: the lead first, as "Team lead", then each role, such as "Outreach researcher".
    const team = [...agentIds.filter((id) => id === campaign.orchestrator), ...agentIds.filter((id) => id !== campaign.orchestrator)]
      .map((id) => id === campaign.orchestrator ? "Team lead" : roleLabel(agentRole(id)));
    const kanban = await readCampaignKanbanStatus(campaign);
    const { waits, ...uses } = toolsOf?.get(campaign.id) ?? {};
    return {
      id: campaign.id, name: campaign.name, description: campaign.description, tone: campaign.tone, notice: campaign.notice,
      status: campaignLifecycleLabel(campaign),
      installed: campaign.installationState === "installed",
      revision: campaign.configuration?.revision,
      blocked: Boolean(campaign.integrationConfigInvalid), setup: campaign.setup,
      kanban, waits: waits || (kanban.state === "ready" && Boolean(kanban.counts.blocked)),
      agentCount: agentIds.length, team, ...uses, playbook: playbook && { id: playbook.id, name: playbook.name },
      brand: brand && { id: brand.id, name: brand.name },
    };
  }));
  // Read after the page's own reads and not waited for, so a slow agent holds nothing up: the cards show at once, and
  // what waits for the owner follows.
  const needs = records && readCampaignLines(records).then(
    ({ lines }) => new Map(lines.flatMap(({ id, state, line }) => state === "needs" && line ? [[id, line] as const] : [])),
    () => new Map<string, string>(),
  );
  return (
    <CampaignLibrary
      saved={saved}
      needs={needs}
      setup={isProjectSetupComplete(project) ? undefined : { needsRetry: project?.setup.status === "done" }}
      onboarding={project?.setup.status === "done" && isProjectSetupComplete(project)}
      error={error}
      changeRun={changeCampaignRunAction}
    />
  );
}
