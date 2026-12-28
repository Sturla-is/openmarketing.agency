/**
 * Every campaign's saved numbers by the names its monitoring plan gives them, for an MCP client that answers "how is it
 * going?" or orders a dashboard. The values are the ones the campaign's Results page reads.
 */

import type { AnalyticsDateRange, ObservationQueryResult } from "@/lib/results/analytics";
import { loadAgentWorkspace, WorkspaceRequestError } from "@/lib/server/agent/agent-workspace";
import { formatFor } from "./analytics-repair";
import { plannedFields, readMonitoringPlan } from "./campaign-monitoring";
import { queryCampaignObservations } from "./campaign-observations";
import { readCampaignWork, type WorkFact, type WorkSection } from "./campaign-work";

export type CampaignNumber = {
  /** The plan's name for it, which an order for a dashboard uses. */
  id: string;
  label: string;
  /** One sentence saying what the number is. */
  about: string;
  /** One of the few numbers the owner checks first. */
  headline: boolean;
  format: ReturnType<typeof formatFor>;
} & Pick<ObservationQueryResult["measurements"][string], "labels" | "values" | "latest" | "previous" | "note">;

export type CampaignNumbers = {
  id: string; name: string; running: boolean; updatedAt: string | null; numbers: CampaignNumber[];
  /** What the plan would like to measure and can't yet. */
  gaps: string[];
  error?: string;
};

type Campaign = { id: string; name: string; running: boolean };

/** The campaigns that have started, in the Console's order. */
export async function startedCampaigns(): Promise<Campaign[]> {
  const { records, error } = await loadAgentWorkspace();
  if (!records) throw new WorkspaceRequestError(503, error || "Couldn’t read the campaigns. Check that oma-agent is running.");
  return records.campaigns.filter(({ installationState }) => installationState === "installed")
    .map(({ id, name, lifecycleState }) => ({ id, name, running: lifecycleState === "resumed" || !lifecycleState }));
}

/** One campaign's numbers in a date range. A campaign that can't be read says so and doesn't hide the others. */
export async function readCampaignNumbers(campaign: Campaign, range: AnalyticsDateRange): Promise<CampaignNumbers> {
  try {
    const { plan } = await readMonitoringPlan(campaign.id);
    if (!plan) return { ...campaign, updatedAt: null, numbers: [], gaps: [] };
    const fields = plannedFields(plan, campaign.id);
    const { measurements, lastCollectedAt } = await queryCampaignObservations(campaign.id, range, fields);
    return {
      ...campaign, updatedAt: lastCollectedAt, gaps: plan.gaps.map(({ label }) => label),
      numbers: plan.measures.map(({ id, label, headline }, index) => {
        const { labels, values, latest, previous, note } = measurements[fields[index].id];
        return { id, label, about: fields[index].description ?? "", headline, format: formatFor(fields[index]), labels, values, latest, previous, note };
      }),
    };
  } catch {
    return { ...campaign, updatedAt: null, numbers: [], gaps: [], error: "Couldn’t read this campaign’s numbers." };
  }
}

const factValue = (fact: WorkFact) => "value" in fact
  ? fact.value === null ? "" : fact.unit === "percent" ? `${fact.value}%` : fact.unit === "seconds" ? `${fact.value} seconds` : String(fact.value)
  : fact.at?.slice(0, 10) ?? "";

/** One part of what OMA did, in a line: "Articles: 3 live · 2 sent, no answer yet · last check: 2026-05-04". */
function workLine({ title, stages, status, facts }: WorkSection) {
  const parts = [
    ...stages.filter(({ count }) => count > 0).map(({ label, count }) => `${count} ${label.toLowerCase()}`),
    ...(facts ?? []).flatMap((fact) => factValue(fact) ? [`${fact.label.toLowerCase()}: ${factValue(fact)}`] : []),
    ...(status ? [status.text] : []),
  ];
  return parts.length ? `${title}: ${parts.join(" · ")}` : "";
}

/** What OMA did for a campaign, one line for each part that has something to say. */
export async function campaignWorkLines(id: string): Promise<string[]> {
  const work = await readCampaignWork(id).catch(() => null);
  return (work?.sections ?? []).map(workLine).filter(Boolean);
}
