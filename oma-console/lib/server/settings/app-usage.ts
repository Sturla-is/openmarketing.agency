/**
 * Which campaigns use each of OMA's own apps, as their tools say it. Connections → Apps and the AI clients' `list_apps`
 * both read it here, so they give the same answer.
 */

import type { AppUsage } from "@/lib/apps/apps-view";
import { unconnectedTools } from "@/lib/campaigns/campaign-tools-view";
import { loadAgentWorkspace, readCampaignToolConnections, type CampaignToolConnections } from "@/lib/server/agent/agent-workspace";

/**
 * The apps a campaign's tools run on (`uses`), and those a tool that isn't connected still waits for (`waits`). A tool
 * connected another way counts for neither: WordPress.com through Composio isn't OMA's own WordPress. Nor does one the
 * owner set to "No connection".
 */
export function campaignApps(tools: Pick<CampaignToolConnections, "integrations" | "groups" | "configured" | "connections">) {
  const open = new Set(unconnectedTools(tools).map(({ id }) => id));
  const list = tools.integrations ?? [];
  const uses = new Set(list.flatMap(({ binding }) => binding?.source === "oma-managed" ? [binding.app_id] : []));
  const waits = list.flatMap(({ id, local, binding, explicit }) => !binding && local && !explicit && open.has(id) && !uses.has(id) ? [id] : []);
  return { uses: [...uses], waits };
}

/**
 * Reads every campaign's tools, side by side: one can take seconds while Composio is asked. Undefined when not even the
 * campaigns could be read. It never fails, so a page can show first and let this follow.
 */
export async function readAppUsage(): Promise<AppUsage | undefined> {
  const { records } = await loadAgentWorkspace().catch(() => ({ records: undefined }));
  if (!records) return;
  const read = await Promise.all(records.campaigns.map(async ({ id, name }) => {
    const tools = await readCampaignToolConnections(id).catch(() => undefined);
    // An agent that lists no tools at all hasn't said that there are none.
    return { campaign: { id, name }, apps: tools?.integrations && campaignApps(tools) };
  }));
  const usage: AppUsage = { apps: {}, waiting: {}, unread: [] };
  for (const { campaign, apps } of read) {
    if (!apps) usage.unread.push(campaign);
    for (const app of apps?.uses ?? []) (usage.apps[app] ??= []).push(campaign);
    for (const app of apps?.waits ?? []) (usage.waiting[app] ??= []).push(campaign);
  }
  return usage;
}
