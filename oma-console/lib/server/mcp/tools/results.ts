/**
 * How the campaigns are doing. `read_results` answers it for every campaign in one call. `show_dashboard` draws the few
 * charts that fit the owner's question: the client says which saved numbers to draw and how, and OMA fills in the values,
 * so a chart can't show a number OMA never saved.
 */

import { z } from "zod";

import { analyticsDateRange } from "@/lib/results/analytics";
import { campaignPath } from "@/lib/shared/console-links";
import { campaignWorkLines, readCampaignNumbers, startedCampaigns, type CampaignNumber, type CampaignNumbers } from "@/lib/server/results/campaign-results";
import { defineTool, McpToolError, ShownCard } from "../registry";
import { ownerOrigin } from "./ask-owner";
import { ensureAgentSetup } from "./chat-shared";

const range = analyticsDateRange.optional().describe("`7d`, `28d` (default), `90d` or `all` (since the start).");
const covers = ["route:app/api/workspace/analytics/campaigns/[id]/route.ts#GET", "route:app/api/campaigns/[id]/work/route.ts#GET"];

/** The campaigns asked for, or all of them; an id that isn't a started campaign is named with the ones that are. */
async function chosenCampaigns(ids: string[] | undefined) {
  const campaigns = await startedCampaigns();
  const unknown = ids?.find((id) => !campaigns.some((campaign) => campaign.id === id));
  if (unknown !== undefined) {
    throw new McpToolError(`No started campaign has the id "${unknown}". `
      + (campaigns.length ? `Started campaigns: ${campaigns.map(({ id, name }) => `${id} (${name})`).join(", ")}.` : "No campaign has started yet."));
  }
  return ids ? campaigns.filter(({ id }) => ids.includes(id)) : campaigns;
}

const numberOut = ({ id, label, about, latest, previous, format, note }: CampaignNumber) => ({
  number: id, name: label, about, value: latest, ...(previous !== null && { before: previous }),
  ...((format === "ratio" || format === "percent" || format === "currency" || format === "duration") && { format }), note,
});

export const readResults = defineTool({
  name: "read_results",
  title: "Read results",
  description: "How every campaign is doing, in one call: the numbers the owner checks first with the value `before`, and what "
    + "OMA did. Start here for \"how is my marketing going?\" or any question about results. Pass `campaigns` for all the "
    + "numbers of those campaigns; otherwise `otherNumbers` only names the rest. `value` null means nothing is saved yet, "
    + "which isn't zero. `note` says which days a value covers. In a `ratio`, 0.08 is 8%. This shows the owner nothing: answer in words, "
    + "and draw a chart with show_dashboard when it helps.",
  access: "read",
  input: {
    campaigns: z.array(z.string().min(1).max(64)).min(1).max(12).optional().describe("Only these campaigns, by id, with all their numbers."),
    dateRange: range,
  },
  covers,
  run: async ({ campaigns: ids, dateRange = "28d" }, context) => {
    ensureAgentSetup(context.user.id);
    const campaigns = await Promise.all((await chosenCampaigns(ids)).map(async (campaign) => {
      const [numbers, did] = await Promise.all([readCampaignNumbers(campaign, dateRange), campaignWorkLines(campaign.id)]);
      const first = numbers.numbers.filter(({ headline }) => ids || headline), rest = numbers.numbers.filter((number) => !first.includes(number));
      return {
        id: campaign.id, name: campaign.name, state: campaign.running ? "running" : "paused", ...(numbers.error && { error: numbers.error }),
        did, numbers: first.map(numberOut), ...(rest.length && { otherNumbers: rest.map(({ id, label }) => ({ number: id, name: label })) }),
        ...(numbers.gaps.length && { notMeasuredYet: numbers.gaps }), updatedAt: numbers.updatedAt,
        link: ownerOrigin(context) + campaignPath(campaign.id, "analytics"),
      };
    }));
    return { dateRange, campaigns };
  },
});

const chart = z.object({
  kind: z.enum(["numbers", "line", "bars"]).describe("`numbers`: big figures with their change. `line`: one figure over time, or up to 4 compared. "
    + "`bars`: 2 to 8 figures side by side."),
  title: z.string().trim().min(1).max(80).describe("What it shows, in a few plain words, such as \"Visits by campaign\". No figures: OMA draws those."),
  numbers: z.array(z.object({
    campaign: z.string().min(1).max(64).describe("Campaign `id` from read_results."),
    number: z.string().min(1).max(120).describe("The `number` name from read_results, such as \"visits\"."),
  })).min(1).max(8),
});
type Picked = { campaign: CampaignNumbers; number: CampaignNumber };

function pick(campaigns: CampaignNumbers[], { campaign: id, number: name }: { campaign: string; number: string }): Picked {
  const campaign = campaigns.find((item) => item.id === id)!;
  if (campaign.error) throw new McpToolError(`${campaign.name}: ${campaign.error} Try again, or leave it out.`);
  const number = campaign.numbers.find((item) => item.id === name);
  if (!number) {
    throw new McpToolError(`${campaign.name} has no number called "${name}". ` + (campaign.numbers.length
      ? `It has: ${campaign.numbers.map((item) => `${item.id} (${item.label})`).join(", ")}.` : "OMA hasn't decided what to measure there yet."));
  }
  return { campaign, number };
}

/** A name that tells the picked numbers apart: by campaign when they're the same number, by number in one campaign. */
function nameOf(picked: Picked[]) {
  const same = (values: string[]) => new Set(values).size === 1;
  const oneNumber = same(picked.map(({ number }) => number.label)), oneCampaign = same(picked.map(({ campaign }) => campaign.id));
  return ({ campaign, number }: Picked) => oneCampaign ? number.label : oneNumber ? campaign.name : `${number.label} · ${campaign.name}`;
}

/** The end of a saved period's label ("3 Nov – 1 Dec 2026"), so campaigns saved on other days share one time axis. */
const periodEnd = (label: string) => Date.parse(label.split(" · ")[0].split(" – ").at(-1)! + " UTC");

function timeAxis(numbers: CampaignNumber[]) {
  const labels = [...new Set(numbers.flatMap((number) => number.labels))];
  return numbers.length > 1 && labels.every((label) => Number.isFinite(periodEnd(label))) ? labels.sort((a, b) => periodEnd(a) - periodEnd(b)) : labels;
}

function drawn({ kind, title, numbers }: z.infer<typeof chart>, campaigns: CampaignNumbers[]) {
  const picked = numbers.map((item) => pick(campaigns, item));
  if (kind === "line" && picked.length > 4) throw new McpToolError(`"${title}": a line chart compares at most 4 numbers.`);
  if (kind === "bars" && picked.length < 2) throw new McpToolError(`"${title}": bars compare at least 2 numbers. Use \`numbers\` for one.`);
  if (kind !== "numbers" && new Set(picked.map(({ number }) => number.format)).size > 1) {
    throw new McpToolError(`"${title}": these numbers have different units, so one ${kind === "line" ? "line chart" : "bar chart"} can't compare them. Use \`numbers\`.`);
  }
  const name = nameOf(picked);
  const labels = kind === "line" ? timeAxis(picked.map(({ number }) => number)) : [];
  const notes = new Set(picked.map(({ number }) => number.note));
  return {
    kind, title, ...(kind !== "numbers" && { format: picked[0].number.format, note: notes.size === 1 ? [...notes][0] : "" }),
    ...(kind === "line" && { labels }),
    numbers: picked.map((item) => ({
      name: name(item), about: item.number.about, format: item.number.format, value: item.number.latest, before: item.number.previous, note: item.number.note,
      ...(kind === "line" && { values: labels.map((label) => { const at = item.number.labels.indexOf(label); return at < 0 ? null : item.number.values[at]; }) }),
    })),
  };
}

export const showDashboard = defineTool({
  name: "show_dashboard",
  title: "Show a dashboard",
  app: "dashboard",
  description: "Show the owner one small dashboard made for their question. You choose what to draw: 1 to 4 `charts`, each naming "
    + "saved numbers from read_results; OMA fills in the values and draws it. Pick the fewest charts that answer the question, put "
    + "campaigns to compare in the same chart, and show one dashboard per answer. The owner can change the dates on it.",
  access: "read",
  input: {
    title: z.string().trim().min(1).max(80).describe("The question it answers, in a few plain words, such as \"Which campaign brings visits\"."),
    charts: z.array(chart).min(1).max(4),
    dateRange: range,
  },
  covers,
  run: async ({ title, charts, dateRange = "28d" }, context) => {
    ensureAgentSetup(context.user.id);
    const ids = [...new Set(charts.flatMap(({ numbers }) => numbers.map(({ campaign }) => campaign)))];
    const campaigns = await Promise.all((await chosenCampaigns(ids)).map((campaign) => readCampaignNumbers(campaign, dateRange)));
    const updates = campaigns.flatMap(({ updatedAt }) => updatedAt ? [updatedAt] : []).sort();
    const value = {
      title, dateRange, charts: charts.map((item) => drawn(item, campaigns)), updatedAt: updates.at(-1) ?? null,
      campaigns: campaigns.map(({ id, name }) => ({ id, name, link: ownerOrigin(context) + campaignPath(id, "analytics") })),
    };
    return new ShownCard(value, {
      charts: value.charts.map(({ title, numbers }) => ({ title, numbers: numbers.map(({ name, value, before, note }) => ({ name, value, before, note })) })),
    });
  },
});
