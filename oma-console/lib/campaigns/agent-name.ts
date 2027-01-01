/** Turns saved agent profile IDs such as `seo__content_writer` into readable names. */

export function agentRole(id: string) {
  return id.split("__").at(-1) || id;
}

export function agentDisplayName(agent: { id: string; name: string }) {
  if (agent.name && agent.name !== agent.id) return agent.name;
  // The role OMA gives the agent that leads a campaign; people know it as the team lead, as everywhere else.
  if (agentRole(agent.id) === "orchestrator") return "Team lead";
  return agentRole(agent.id).split(/[-_]+/).filter(Boolean).map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(" ") || agent.id;
}

/** An agent inside a sentence, or opening one: "the team lead" for the one that leads the campaign, any other by its name. */
export function agentInSentence(id: string | null | undefined, opens = false) {
  const named = !id ? "the agent" : agentRole(id) === "orchestrator" ? "the team lead" : agentDisplayName({ id, name: id });
  return opens ? named[0].toUpperCase() + named.slice(1) : named;
}

export function agentInitials(name: string) {
  const [first = "?", second] = name.match(/[\p{L}\p{N}]+/gu) ?? [];
  return (second ? first[0] + second[0] : first.slice(0, 2)).toUpperCase();
}
