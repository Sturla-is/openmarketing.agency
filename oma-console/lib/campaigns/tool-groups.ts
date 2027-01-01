/**
 * Alternative tools for one job, such as video generation: the owner connects one or more, and the others never hold
 * the campaign back. An agent without groups sends none, and then every tool stands on its own.
 */

import type { CampaignToolConnections, ToolIntegration } from "../server/agent/agent-workspace";

type Status = Pick<CampaignToolConnections, "integrations" | "groups">;

/** `needed`: "one" of them is connected before the start, or "none" has to be. */
export type ToolGroup = { id: string; name: string; needed: "one" | "none"; rows: ToolIntegration[] };

/** The campaign's groups that have a tool, each with its tools in their saved order. A tool belongs to one at most. */
export function toolGroups({ integrations = [], groups = [] }: Status): ToolGroup[] {
  const taken = new Set<string>();
  return groups.flatMap(({ id, name, needed, integrations: members }) => {
    const rows = integrations.filter((row) => !taken.has(row.id) && (row.group ? row.group === id : members.includes(row.id)));
    rows.forEach((row) => taken.add(row.id));
    return rows.length ? [{ id, name, needed, rows }] : [];
  });
}

/** What a group still asks of the owner, in one line. `connected`: whether one of its tools is. */
export function groupLine({ needed, rows }: Pick<ToolGroup, "needed" | "rows">, connected: boolean) {
  const several = rows.length > 1;
  if (connected) return several ? "You can connect more, or skip the rest." : "Connected.";
  if (needed === "none") return several ? "Connect one or more for this campaign, or skip them." : "Connect it for this campaign, or skip it.";
  return several ? "Connect one or more. You can skip the rest." : "Connect it for this campaign.";
}

/**
 * Whether a group is just one optional tool under its own name, which the agent makes of a tool nobody has to connect
 * (`_own_group` in setup_questions.py), such as Umami. There is nothing to choose in it, so its tool is listed with the others.
 */
export function ownGroup({ name, needed, rows }: Pick<ToolGroup, "name" | "needed" | "rows">) {
  return needed === "none" && rows.length === 1 && rows[0].name === name;
}

/** The tools that stand on their own. One that names a group nobody described does too, so it is never overlooked. */
export function ungroupedTools(status: Status) {
  const grouped = new Set(toolGroups(status).flatMap(({ rows }) => rows.map(({ id }) => id)));
  return (status.integrations ?? []).filter(({ id }) => !grouped.has(id));
}

/** One thing the start waits for: a tool, or one tool of a group (`chooseFrom`: which ones). */
export type MissingNeed = { id: string; name: string; chooseFrom?: { id: string; name: string }[] };
export type StartNeed = MissingNeed & { connected: boolean };

/**
 * What the campaign needs before it starts: each tool on its own, then each needed group as one thing. `held` are the
 * tools that still hold back the start (`unconnectedTools`). An optional group is not among them.
 */
export function startNeeds(status: Status, held: ReadonlySet<string>): StartNeed[] {
  return [
    ...ungroupedTools(status).map(({ id, name }) => ({ id, name, connected: !held.has(id) })),
    ...toolGroups(status).filter(({ needed }) => needed === "one").map(({ id, name, rows }) => ({
      id: `group:${id}`, name, connected: !rows.some((row) => held.has(row.id)), chooseFrom: rows.map((row) => ({ id: row.id, name: row.name })),
    })),
  ];
}
