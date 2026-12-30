/**
 * The desktop app's words for messages written for someone who runs a server. There the owner can't start a service, set
 * a variable or replace a key, so a part of OMA that doesn't answer gets one plain line, and its parts are just "OMA".
 */

export const stillStarting = "OMA is still starting. Try again in a moment.";

/** What a server's owner reads while the agent, the workspace or the task board doesn't answer. */
const serverWords = [
  // A variable's name. Lowercase it's a chat's or a tool's own name, in a message that stays.
  /OMA_[A-Z]/,
  /oma-agent gateway|gateway key|gateway is offline|oma-agent .*HTTP 50[234]/i,
  /reach (?:oma-agent|the agent workspace|your workspace)|check (?:that )?oma-agent|check that the agent (?:image|runtime)|running OMA Agent/i,
  /(?:agent|campaign) workspace (?:is|and)|workspace service|MCP registry is unavailable|oma-agent’s default profile\./i,
  /kanban board is unavailable|could not (?:read|list|look up) the .*kanban/i,
];
const notAnswering = [
  ...serverWords,
  /couldn’t (?:check whether \w+ asked to change|load the (?:tasks that need|drafts waiting for) you|load publications for this campaign|load the campaign’s instructions|read the campaign’s board|read the accounts OMA keeps|read campaign (?:activity|progress) from)/i,
];
const wrong = "Something went wrong. Try again.";
/** A model with the keys the app brings. `plain` says it differently when the owner set up their own. */
export const modelFailed = "OMA can’t use its AI model right now. Try again in a moment.";

/** The first that matches replaces the whole message. */
const whole: [RegExp, string][] = [
  [/model provider(?:’s API key| rejected| denied| could not serve)|connect to the model provider/i, modelFailed],
  // OMA answered here. Only its channels don't run, and that can stay so: it isn't "still starting".
  [/^the gateway is offline\. saved changes/i, "Channels aren’t running yet. Saved changes apply when they start."],
  [/^gateway offline$/i, "Not running yet"],
  // An agent without channels: trying again doesn't bring them.
  [/^(?:channels|linking whatsapp) requires an? .*running OMA Agent/i, "Update OMA to use Channels."],
  ...notAnswering.map((pattern): [RegExp, string] => [pattern, stillStarting]),
  [/^publication reviews require oma-agent/i, "Update OMA to review publications here."],
  [/account requires a passkey/i, "This account needs a passkey, so OMA can’t link it."],
  [/oma-agent (?:returned|didn’t return|did not report)|agent workspace (?:returned|request)/i, wrong],
];

const named = (text: string) => text.replace(/(\boma-agent\b.*) \(HTTP \d+\)/, "$1").replace("when the gateway starts", "when channels start")
  .replace(/\boma-agent\b|\bthe gateway\b/gi, "OMA").replace(" and agent logs", "");

/** `status`: what OMA answered with, if it did. Then it isn't starting, so the message says what went wrong instead. */
export function plainWords(text: string, status?: number): string {
  const words = whole.find(([pattern]) => pattern.test(text))?.[1];
  if (words === stillStarting && status !== undefined && status !== 503 && status !== 504) {
    const problem = /^.*?[.!?](?=\s|$)/.exec(text)?.[0] ?? text;
    return serverWords.some((pattern) => pattern.test(problem)) ? wrong : named(problem) + (/try again|refresh/i.test(text) ? " Try again." : "");
  }
  return words ?? named(text);
}
