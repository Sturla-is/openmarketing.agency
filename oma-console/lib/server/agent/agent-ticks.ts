/** The checks that wait for the owner's tick in their own browser, and what became of the last ones. */

import { z } from "zod";
import { taskId } from "./agent-live-browser";
import { workspaceId, workspaceRequest, WorkspaceRequestError } from "./agent-workspace";

const path = "/workspace/ticks";
const kind = z.enum(["turnstile", "recaptcha", "hcaptcha"]);
const tick = z.object({
  campaign: workspaceId, board: z.string(), task: taskId, asked_at: z.string(), site: z.string(), url: z.string().regex(/^https?:\/\//),
  // waiting, opening (OMA loads its page), ready, sending; then sent, refused (the site asked again) or again (OMA asks once more).
  state: z.enum(["waiting", "opening", "ready", "sending", "sent", "refused", "again"]), says: z.string(),
  check: z.object({ kind, sitekey: z.string(), action: z.string(), cdata: z.string(), enterprise: z.boolean(), invisible: z.boolean() }),
});
export type Tick = z.infer<typeof tick>;

const code = z.string().min(1).max(8192).optional();
const tickRequest = z.discriminatedUnion("action", [
  z.object({ action: z.literal("open"), campaign: workspaceId, task: taskId }).strict(),
  z.object({ action: z.literal("code"), page: z.string().max(2048).regex(/^https?:\/\//),
    codes: z.object({ turnstile: code, recaptcha: code, hcaptcha: code }).strict() }).strict(),
]);

const unreadable = () => new WorkspaceRequestError(502, "The agent workspace returned an invalid check.");

export async function readTicks(): Promise<Tick[]> {
  const result = z.object({ ticks: z.array(tick) }).safeParse(await workspaceRequest(path));
  if (!result.success) throw unreadable();
  return result.data.ticks;
}

/** The owner opened the site, so OMA gets its page ready; or their bookmark brought the code of the box they ticked. */
export async function updateTick(input: unknown): Promise<Tick> {
  const request = tickRequest.safeParse(input);
  if (!request.success) throw new WorkspaceRequestError(422, "That isn’t a tick OMA can use.");
  const result = tick.safeParse(await workspaceRequest(path, request.data, "POST"));
  if (!result.success) throw unreadable();
  return result.data;
}
