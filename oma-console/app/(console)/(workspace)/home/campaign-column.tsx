/**
 * Home's column beside the chat: the campaign that did the most this week, and what each campaign is doing right now.
 * The console shell draws the chat across the rest of the screen, with the conversation from `?chat=`.
 */

import { ChatCampaigns } from "@/components/chat/chat-campaigns";
import { OmaSurvey } from "@/components/shell/oma-survey";
import { agentRole } from "@/lib/onboarding/onboarding-progress";
import { campaignAgentIds } from "@/components/documents/workspace-records";
import { campaignLines, mostActive, type OverviewCampaign, type OverviewPublication } from "@/lib/chat/chat-overview";
import { requireUser } from "@/lib/auth/dal";
import { loadPublicationCalendar } from "@/lib/server/publications/agent-publications";
import { readCampaignProgress } from "@/lib/server/campaigns/campaign-progress";
import { loadPageWorkspace } from "@/lib/server/agent/page-workspace";
import { surveyOpen } from "@/lib/server/settings/survey";

const day = 24 * 60 * 60 * 1000;

/** Each installed campaign's line, from its board and the publications from a week ago to a fortnight ahead. */
async function loadCampaignLines() {
  const { records } = await loadPageWorkspace();
  const saved = (records?.campaigns ?? []).filter(({ installationState }) => installationState === "installed");
  if (!records || !saved.length) return { lines: [], published: false };
  const now = Date.now();
  const [calendar, boards] = await Promise.all([
    // The last seven days for the week's counts, and the next fortnight for what goes out next.
    loadPublicationCalendar({ start: new Date(now - 7 * day).toISOString(), end: new Date(now + 14 * day).toISOString() })
      .catch(() => ({ publications: [] })),
    Promise.all(saved.map((campaign) => readCampaignProgress(campaign.id).then(
      ({ board }) => board.state === "ready" ? board.tasks.map(({ title, status }) => ({ title, status })) : null,
      () => null,
    ))),
  ]);
  const campaigns: OverviewCampaign[] = saved.map((campaign, index) => {
    const ids = campaignAgentIds(records, campaign);
    return {
      id: campaign.id, name: campaign.name, description: campaign.description, tone: campaign.tone,
      running: campaign.lifecycleState === "resumed" || !campaign.lifecycleState,
      team: [...ids.filter((id) => id === campaign.orchestrator).map(() => "lead"),
        ...ids.filter((id) => id !== campaign.orchestrator).map(agentRole)],
      tasks: boards[index],
    };
  });
  const publications: OverviewPublication[] = calendar.publications.map(({ campaignId, status, kind, platform, at, deliveryState }) => ({
    campaignId, status, kind, platform, at, deliveryState,
  }));
  return { lines: campaignLines(campaigns, publications, now), published: publications.some(({ status }) => status === "published") };
}

export async function CampaignColumn() {
  const user = await requireUser();
  const { lines, published } = await loadCampaignLines();
  // With a post out, the person has seen OMA do its whole job: the moment to ask how it went.
  const ask = published && await surveyOpen(user.id);
  return <>
    <ChatCampaigns lines={lines} top={mostActive(lines)} />
    {ask && <OmaSurvey />}
  </>;
}
