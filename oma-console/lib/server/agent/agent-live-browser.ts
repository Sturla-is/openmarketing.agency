/** Shows the publisher's open browser tab to a person and passes their clicks and typing to it. */

import { z } from "zod";
import { IN_APP } from "@/lib/publications/live-browser";
import { publicationId, workspaceId, workspaceRequest, WorkspaceRequestError } from "./agent-workspace";

const picture = z.object({
  // Camofox screenshots arrive as PNG, the other browser backend's as JPEG.
  image: z.string().regex(/^data:image\/(?:jpeg|png);base64,[A-Za-z0-9+/=]+$/),
  width: z.number().positive(), height: z.number().positive(), url: z.string(), reason: z.string(),
});
export type LiveBrowserPicture = z.infer<typeof picture>;

export const liveBrowserAction = z.discriminatedUnion("type", [
  z.object({ type: z.literal("click"), x: z.number().min(0).max(10_000), y: z.number().min(0).max(10_000) }).strict(),
  z.object({ type: z.literal("drag"), x: z.number().min(0).max(10_000), y: z.number().min(0).max(10_000),
    toX: z.number().min(0).max(10_000), toY: z.number().min(0).max(10_000) }).strict(),
  z.object({ type: z.literal("text"), text: z.string().min(1).max(500) }).strict(),
  z.object({ type: z.literal("key"), key: z.enum(["Enter", "Tab", "Backspace", "Escape", "ArrowUp", "ArrowDown", "Space"]) }).strict(),
  z.object({ type: z.literal("scroll"), dy: z.number().int().min(-5_000).max(5_000) }).strict(),
]);
export type LiveBrowserAction = z.infer<typeof liveBrowserAction>;

/** A publisher card that asks a person for a step in its browser before it has a listing (signing up to read a form). */
export const taskId = z.string().regex(/^t_[0-9a-f]{8}$/);

/** The publisher's browser for a listing (its publication id) or for a card with no listing yet (its task id). */
function browserPath(campaignId: string, id: string) {
  if (!workspaceId.safeParse(campaignId).success) throw new WorkspaceRequestError(404, "Publication not found.");
  if (taskId.safeParse(id).success) return `/workspace/campaigns/${campaignId}/tasks/${id}/browser`;
  if (!publicationId.safeParse(id).success) throw new WorkspaceRequestError(404, "Publication not found.");
  return `/workspace/campaigns/${campaignId}/publications/${id}/browser`;
}

/** What the owner's own browser needs on a site: the `pages` they can pass its `check` on, the best one first, and whether that
 *  one shows them the check's `box`. `tried`: it came up on each of them when OMA tried; otherwise the site kept OMA out. */
export const onSite = z.object({
  pages: z.array(z.string().regex(/^https?:\/\//)).min(1), box: z.boolean(), tried: z.boolean(),
  check: z.object({ kind: z.enum(["turnstile", "recaptcha", "hcaptcha"]), sitekey: z.string(), action: z.string(), cdata: z.string(),
    enterprise: z.boolean(), invisible: z.boolean(), score: z.boolean() }),
});

const browserStep = z.object({ url: z.string(), reason: z.string(), asked_at: z.string(), tick: onSite.optional() });
/** `tick`: a check the owner ticks in their own browser (`agent-ticks.ts`), instead of a step in the publisher's page. */
export type BrowserStep = { url: string; reason: string; askedAt: string; tick?: z.infer<typeof onSite> };

/** The step a blocked publisher card asks in its browser, or null when it asks none. */
export async function readBrowserStep(campaignId: string, task: string): Promise<BrowserStep | null> {
  if (!workspaceId.safeParse(campaignId).success || !taskId.safeParse(task).success) return null;
  try {
    const step = browserStep.safeParse(await workspaceRequest(`/workspace/campaigns/${campaignId}/tasks/${task}/browser-step`));
    return step.success ? { url: step.data.url, reason: step.data.reason, askedAt: step.data.asked_at, ...(step.data.tick && { tick: step.data.tick }) } : null;
  } catch (error) {
    if (error instanceof WorkspaceRequestError && error.status === 404) return null;
    throw error;
  }
}

function checked(value: unknown) {
  const result = picture.safeParse(value);
  if (!result.success) throw new WorkspaceRequestError(502, "The agent workspace returned an invalid browser picture.");
  return result.data;
}

export async function readLiveBrowser(campaignId: string, id: string) {
  return checked(await workspaceRequest(browserPath(campaignId, id)));
}

// OMA Desktop opens the publisher's browser as a normal window on the person's own computer, in place of its screen.
const appWindow = z.object({
  mode: z.literal("window"), state: z.enum(["closed", "opening", "open", "done", "closing"]), failed: z.boolean(),
  url: z.string(), reason: z.string(),
});
export type LiveBrowserWindow = z.infer<typeof appWindow>;
const windowAction = z.object({ type: z.literal("window"), open: z.boolean() }).strict();
const onDesktop = () => process.env.OMA_DESKTOP === "1";

/** The headers of each answer about the browser. The page must know that it is in the app also when it hears of no window yet. */
export const liveBrowserHeaders = (): Record<string, string> => ({ "Cache-Control": "private, no-store", ...(onDesktop() && { [IN_APP]: "1" }) });

function checkedWindow(value: unknown) {
  const result = appWindow.safeParse(value);
  if (!result.success) throw new WorkspaceRequestError(502, "The agent workspace returned an invalid browser window.");
  return result.data;
}

export async function actInLiveBrowser(campaignId: string, id: string, input: LiveBrowserAction): Promise<LiveBrowserPicture>;
export async function actInLiveBrowser(campaignId: string, id: string, input: unknown): Promise<LiveBrowserPicture | LiveBrowserWindow>;
export async function actInLiveBrowser(campaignId: string, id: string, input: unknown) {
  const asked = onDesktop() ? windowAction.safeParse(input) : undefined;
  if (asked?.success) return checkedWindow(await workspaceRequest(browserPath(campaignId, id), asked.data, "POST"));
  const action = liveBrowserAction.safeParse(input);
  if (!action.success) throw new WorkspaceRequestError(422, "Send a click, drag, text, key or scroll.");
  return checked(await workspaceRequest(browserPath(campaignId, id), action.data, "POST"));
}

// Where the real screen of the publisher's browser is (a loopback noVNC port and its VNC password), for the Console's
// screen relay and the person's viewer. Only while the publication waits on a person's step.
const screen = z.object({
  port: z.number().int().min(1).max(65_535), password: z.string().regex(/^[0-9a-f]{8}$/), url: z.string(), reason: z.string(),
});

export async function readLiveScreen(campaignId: string, id: string) {
  const value = await workspaceRequest(`${browserPath(campaignId, id)}/screen`);
  if (onDesktop()) return checkedWindow(value);
  const result = screen.safeParse(value);
  if (!result.success) throw new WorkspaceRequestError(502, "The agent workspace returned an invalid browser screen.");
  return result.data;
}
