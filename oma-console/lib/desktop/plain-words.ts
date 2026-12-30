/**
 * The desktop app's words for messages written for someone who runs a server. There the owner can't start a service, set
 * a variable or replace a key, so a part of OMA that doesn't answer gets one plain line, and its parts are just "OMA".
 */

export const stillStarting = "OMA is still starting. Try again in a moment.";

/** What a server's owner reads while the agent, the workspace or the task board doesn't answer. */
const notAnswering = [
  /OMA_[A-Z]|oma-agent gateway|gateway key|gateway is offline|oma-agent .*HTTP 50[234]/i,
  /reach (?:oma-agent|the agent workspace|your workspace)|check (?:that )?oma-agent|check that the agent (?:image|runtime)|running OMA Agent/i,
  /(?:agent|campaign) workspace (?:is|and)|workspace service|MCP registry is unavailable|oma-agent’s default profile\.|check whether \w+ asked to change/i,
  /couldn’t (?:load the (?:tasks that need|drafts waiting for) you|load publications for this campaign|load the campaign’s instructions|read the campaign’s board|read the accounts OMA keeps|read campaign (?:activity|progress) from)/i,
  /kanban board is unavailable|could not (?:read|list|look up) the .*kanban/i,
];

/** The first that matches replaces the whole message. */
const whole: [RegExp, string][] = [
  // The model, whose keys the app brings itself.
  [/model provider(?:’s API key| rejected| denied| could not serve)|connect to the model provider/i, "OMA can’t use its AI model right now. Try again in a moment."],
  ...notAnswering.map((pattern): [RegExp, string] => [pattern, stillStarting]),
  [/^gateway offline$/i, "Starting"],
  [/account requires a passkey/i, "This account needs a passkey, so OMA can’t link it."],
  [/oma-agent (?:returned|didn’t return|did not report)|agent workspace (?:returned|request)/i, "Something went wrong. Try again."],
];

export function plainWords(text: string): string {
  return whole.find(([pattern]) => pattern.test(text))?.[1]
    ?? text.replace(/(\boma-agent\b.*) \(HTTP \d+\)/, "$1").replace(/\boma-agent\b|\bthe gateway\b/gi, "OMA").replace(" and agent logs", "");
}
