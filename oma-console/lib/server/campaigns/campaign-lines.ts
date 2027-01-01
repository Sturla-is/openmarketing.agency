/**
 * What each installed campaign is doing right now, one line each, as Home's column and its message, Campaigns and the
 * AI clients tell it: read from its board and its publications from a week ago to a fortnight ahead.
 */

import { cache } from "react";

import { campaignAgentIds } from "@/components/documents/workspace-records";
import { campaignLines, type CampaignLine, type OverviewCampaign, type OverviewPublication } from "@/lib/chat/chat-overview";
import { agentRole } from "@/lib/onboarding/onboarding-progress";
import { shortText } from "@/lib/publications/draft-identity";
import { listWorkspaceTasks } from "@/lib/server/agent/workspace-tasks";
import { campaignBoard } from "@/lib/server/campaigns/campaign-blockers";
import type { TonedWorkspace } from "@/lib/server/campaigns/campaign-tones";
import { loadPublicationCalendar } from "@/lib/server/publications/agent-publications";

const day = 24 * 60 * 60 * 1000;

/**
 * `published`: something went out in the last seven days. Read once per request for the same records, so Home's column
 * and the message beside it can't disagree.
 */
export const readCampaignLines = cache(async (records: TonedWorkspace | undefined): Promise<{
  lines: CampaignLine[]; published: boolean;
}> => {
  const saved = (records?.campaigns ?? []).filter(({ installationState }) => installationState === "installed");
  if (!records || !saved.length) return { lines: [], published: false };
  const now = Date.now();
  const [calendar, boards] = await Promise.all([
    // The last seven days for the week's counts, and the next fortnight for what goes out next.
    loadPublicationCalendar({ start: new Date(now - 7 * day).toISOString(), end: new Date(now + 14 * day).toISOString() })
      .catch(() => ({ publications: [] })),
    // Every campaign's board in one read.
    listWorkspaceTasks().catch(() => []),
  ]);
  const campaigns: OverviewCampaign[] = saved.map((campaign) => {
    const ids = campaignAgentIds(records, campaign);
    const board = campaignBoard(boards, campaign);
    return {
      id: campaign.id, name: campaign.name, description: campaign.description, tone: campaign.tone,
      running: campaign.lifecycleState === "resumed" || !campaign.lifecycleState,
      team: [...ids.filter((id) => id === campaign.orchestrator).map(() => "lead"),
        ...ids.filter((id) => id !== campaign.orchestrator).map(agentRole)],
      tasks: board && !board.unavailable ? board.tasks : null, board: board?.slug, waiting: campaign.state?.awaitingApproval,
    };
  });
  const publications: OverviewPublication[] = calendar.publications.map(
    ({ id, campaignId, status, kind, platform, at, deliveryState, title, excerpt, blocked, personStep }) =>
      ({ id, campaignId, status, kind, platform, at, deliveryState, title: title.trim() || shortText(excerpt),
        held: Boolean(blocked || personStep) }));
  return { lines: campaignLines(campaigns, publications, now), published: publications.some(({ status }) => status === "published") };
});
