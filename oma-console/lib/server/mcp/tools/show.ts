/**
 * The cards. A client draws a tool's card on every call, so reading and showing are separate tools: a client may read as
 * much as it needs to understand, and the owner sees only the card it chose to show. Each show_ tool draws what one
 * read_ or list_ tool returns; show_dashboard is made to order.
 */

import { loadAgentWorkspace } from "@/lib/server/agent/agent-workspace";
import { workspaceTones } from "@/lib/server/campaigns/campaign-tones";
import type { WidgetName } from "../apps";
import { ShownCard, ToolResultWithImages, type ConsoleTool, type ToolArea } from "../registry";
import { area as approvals } from "./approvals";
import { area as campaigns } from "./campaigns";
import { showDashboard } from "./results";
import { readTodayTool } from "./today";

/** The cards that show campaigns in their colours. */
const coloured = new Set<WidgetName>(["campaigns", "publication", "calendar", "assets"]);

/** Each campaign's own colour by its id, as Console shows it; none when the workspace can't be read. */
async function campaignTones() {
  const { records } = await loadAgentWorkspace();
  return records && Object.fromEntries(workspaceTones(records.campaigns));
}

const reads = [readTodayTool, ...approvals.tools, ...campaigns.tools] as ConsoleTool[];

function show(name: string, title: string, app: WidgetName, from: string, description: string): ConsoleTool {
  const read = reads.find((tool) => tool.name === from)!;
  return {
    name, title, app, access: "read", input: read.input, covers: read.covers,
    description: `${description} Use it when the owner wants to see this or act on it; to answer in words, use ${from}, which takes the same inputs and shows nothing.`,
    run: async (input, context) => {
      const [result, tones] = await Promise.all([read.run(input, context), coloured.has(app) ? campaignTones() : undefined]);
      const value = result instanceof ToolResultWithImages ? result.value : result;
      return new ShownCard(tones ? { ...value as object, campaignTones: tones } : value);
    },
  };
}

export const area: ToolArea = {
  tools: [
    show("show_today", "Show what needs the owner", "today", "read_today",
      "Show the owner one short card with what needs them, with buttons to approve and answer, and what went out and goes out next."),
    showDashboard as ConsoleTool,
    show("show_approvals", "Show the approvals queue", "publication", "list_approvals",
      "Show the owner the whole approvals queue as cards: each draft as its platform shows it, with Edit and Approve, and each blocked task with its answers."),
    show("show_publication", "Show a draft", "publication", "read_publication",
      "Show the owner one draft as its platform shows it, to edit, approve, skip or move."),
    show("show_calendar", "Show the calendar", "calendar", "read_publication_calendar",
      "Show the owner a week of the publication calendar, where they can move a post."),
    show("show_campaigns", "Show the campaigns", "campaigns", "list_campaigns",
      "Show the owner their campaigns as cards, each with its tools, agents and progress; a card opens the campaign's overview."),
    show("show_campaign_progress", "Show a campaign's progress", "progress", "read_campaign_progress",
      "Show the owner one campaign's tasks by status, its model budget and its recent publications."),
    show("show_campaign_tools", "Show a campaign's tools", "tool-connections", "read_campaign_tools",
      "Show the owner the tools one campaign needs, with buttons to connect them."),
    show("show_tasks", "Show the tasks", "tasks", "list_kanban_tasks", "Show the owner the agents' tasks as a list with their status."),
    show("show_task", "Show a task", "tasks", "read_kanban_task", "Show the owner one task, with its answers when it waits for them."),
    show("show_assets", "Show the assets", "assets", "list_asset_library", "Show the owner the pictures, videos and files the campaigns made."),
  ],
};
