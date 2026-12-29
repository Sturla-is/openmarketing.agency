/**
 * What the External MCP page needs to connect one campaign tool to its provider's own MCP server. The link names only
 * the campaign and the tool: the address and how it signs in come from OMA's catalog, never from the link.
 */

import { connectsByMcp } from "@/lib/campaigns/campaign-tools-view";
import { readCampaignToolConnections, workspaceId, type CampaignToolConnections, type SavedCampaign } from "@/lib/server/agent/agent-workspace";
import { loadPageWorkspace } from "@/lib/server/agent/page-workspace";
import { campaignToolsPath } from "@/lib/shared/console-links";

export type ExternalMcpSetup = {
  campaign: { id: string; name: string };
  tool: { id: string; name: string };
  url: string;
  auth: "headers" | "oauth";
  /** The header its key goes in, when it signs in with one. */
  header?: string;
  /** The campaign's revision, which saving the connection names. */
  revision?: string;
  /** The endpoint the campaign's tool uses already. */
  linked?: string;
  /** The campaign's own page for its tools. */
  back: string;
};
export type ExternalMcpSetupResult = { setup?: ExternalMcpSetup; problem?: { text: string; back?: string } };

type Read = {
  campaign: (id: string) => Promise<Pick<SavedCampaign, "id" | "name" | "installationState" | "configuration"> | undefined>;
  tools: (id: string) => Promise<CampaignToolConnections>;
};
const live: Read = {
  campaign: async (id) => (await loadPageWorkspace()).records?.campaigns.find((campaign) => campaign.id === id),
  tools: readCampaignToolConnections,
};

type Query = Record<string, string | string[] | undefined>;

/** Nothing for a page opened without a tool; a problem to show when the tool can't be connected this way. */
export async function externalMcpSetup(query: Query, read: Read = live): Promise<ExternalMcpSetupResult> {
  if (query.campaign === undefined && query.tool === undefined) return {};
  const unknown = { problem: { text: "OMA doesn’t know this tool’s address. Open the campaign and choose Connect there." } };
  const campaignId = workspaceId.safeParse(query.campaign).data, toolId = workspaceId.safeParse(query.tool).data;
  if (!campaignId || !toolId) return unknown;
  let campaign: Awaited<ReturnType<Read["campaign"]>>, tools: CampaignToolConnections;
  try {
    campaign = await read.campaign(campaignId);
    if (!campaign) return unknown;
    tools = await read.tools(campaignId);
  } catch {
    return { problem: { text: "OMA couldn’t check the campaign’s tools. Reload this page to try again." } };
  }
  // Before it starts, the connect step; it goes on to the setup chat or the campaign by itself.
  const back = campaign.installationState === "installed" ? campaignToolsPath(campaignId) : `/campaigns/${campaignId}/connect`;
  const row = tools.integrations?.find(({ id }) => id === toolId);
  if (!row?.external_mcp || !connectsByMcp(row)) return { problem: { ...unknown.problem, back } };
  if (tools.early) return { problem: { text: `You can connect ${row.name} once the campaign’s plan is ready.`, back } };
  const { url, auth, header } = row.external_mcp;
  return { setup: {
    campaign: { id: campaignId, name: campaign.name }, tool: { id: toolId, name: row.name }, url,
    auth: auth === "oauth" ? "oauth" : "headers", ...(auth === "header" && header && { header }),
    revision: tools.revision ?? campaign.configuration?.revision,
    ...(row.binding?.source === "external-mcp" && { linked: row.binding.endpoint_id }), back,
  } };
}
