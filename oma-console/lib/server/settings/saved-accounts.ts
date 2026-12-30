/**
 * Settings → Passwords: the accounts OMA keeps in its vault, and one account's password when the owner asks for it. Only
 * a person signed in to the Console gets either: no MCP tool covers this, and an agent's keys don't open it.
 */

import { z } from "zod";

import {
  accountKinds, savedAccountId, type RevealedPassword, type SavedAccount, type SavedAccounts,
} from "@/lib/settings/saved-accounts";
import { workspaceConfigured, workspaceRequest, WorkspaceRequestError, type SavedCampaign } from "@/lib/server/agent/agent-workspace";
import { ApiError } from "@/lib/server/shared/api-error";
import { json, readJson, sameOriginPost } from "@/lib/server/shared/http";
import { campaignPath } from "@/lib/shared/console-links";
import { plain } from "@/lib/server/desktop/plain";
import { isDesktop } from "@/lib/server/shared/desktop";

const PATH = "/workspace/accounts";

/** A web address safe to link to; anything else is left out. */
function webLink(value: string | null) {
  const url = URL.parse(value ?? "");
  return url && ["https:", "http:"].includes(url.protocol) && !url.username && !url.password ? url.href : null;
}

const moment = z.string().nullable().transform((value) => value && Number.isFinite(Date.parse(value)) ? value : null);
// Names every field it keeps, so a password sent here by mistake never reaches the page.
const account = z.object({
  id: z.string().regex(savedAccountId), kind: z.enum(accountKinds), name: z.string().trim().min(1).max(300),
  site: z.string().nullable().transform(webLink), identifier: z.string().max(1000),
  made_by: z.enum(["oma", "you", "oma-reset", "install"]), created_at: moment, changed_at: moment,
  reset_pending: z.boolean(), has_previous: z.boolean(), revealable: z.boolean(),
}).transform((value): SavedAccount => ({
  id: value.id, kind: value.kind, name: value.name, site: value.site, identifier: value.identifier, madeBy: value.made_by,
  createdAt: value.created_at, changedAt: value.changed_at, resetPending: value.reset_pending, hasPrevious: value.has_previous,
  revealable: value.revealable && value.kind !== "product",
}));
const accountList = z.object({
  accounts: z.array(z.unknown()),
  unavailable: z.array(z.object({ source: z.string(), message: z.string().trim().min(1).max(500) })),
});

/** The desktop app has no hosted apps, so nothing about them is listed there, nor that they can't be reached. */
function withoutApps({ accounts, unavailable }: z.infer<typeof accountList>) {
  return {
    accounts: accounts.filter((value) => !(value instanceof Object && "kind" in value && value.kind === "app")),
    unavailable: unavailable.filter(({ source }) => source !== "apps"),
  };
}

/** Every account OMA keeps, without its password. It never throws. */
export async function readSavedAccounts(): Promise<SavedAccounts> {
  const nothing = (error: string): SavedAccounts => ({ accounts: [], unavailable: [], skipped: 0, error });
  if (!workspaceConfigured()) return nothing("Start the full Open Marketing Agency stack to see the passwords it keeps.");
  try {
    const list = accountList.parse(await workspaceRequest(PATH));
    const { accounts, unavailable } = isDesktop() ? withoutApps(list) : list;
    const read = accounts.flatMap((value) => account.safeParse(value).data ?? []);
    return { accounts: read, unavailable, skipped: accounts.length - read.length };
  } catch (error) {
    if (error instanceof WorkspaceRequestError && error.status === 404) return nothing("Update OMA to see its passwords here.");
    // The vault can't be opened, or the workspace can't be reached: the message says which.
    if (error instanceof WorkspaceRequestError && error.status === 503) return nothing(error.message);
    return nothing(plain("Couldn’t read the accounts OMA keeps. Reload the page to try again.", error));
  }
}

/** Where the owner changes a product's test account: the Setup tab of a campaign that signs in with it. */
export function productAccountHref({ id, site, identifier }: SavedAccount,
  campaigns: Pick<SavedCampaign, "id" | "installationState" | "appLogin">[]) {
  const origin = URL.parse(site ?? "")?.origin;
  const campaign = campaigns.find(({ appLogin }) => appLogin?.saved
    && (appLogin.saved.id === id || (appLogin.saved.origin === origin && appLogin.saved.identifier === identifier)));
  if (!campaign) return undefined;
  return campaign.installationState === "installed" ? `${campaignPath(campaign.id, "settings")}#app-sign-in` : `/campaigns/${campaign.id}/connect`;
}

const revealed = z.object({ password: z.string().min(1).max(4096), previous_password: z.string().min(1).max(4096).nullable() })
  .transform((value): RevealedPassword => ({ password: value.password, previousPassword: value.previous_password }));

/** POST: one account's password. Fixed words for every failure, so nothing the vault said can carry a password out. */
export async function revealPasswordResponse(request: Request, id: string, getOwner: () => Promise<{ id: string } | null>) {
  if (!await getOwner()) return json({ error: "Sign in to see your passwords." }, 401);
  if (!sameOriginPost(request)) return json({ error: "Show passwords from Settings in the Console." }, 403);
  if (new URL(request.url).search) return json({ error: "This endpoint doesn’t take query parameters." }, 422);
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")) return json({ error: "Expected a JSON request." }, 415);
  const gone = "This account isn’t there any more. Reload the page.";
  if (!savedAccountId.test(id)) return json({ error: gone }, 404);
  try {
    if (!z.strictObject({}).safeParse(await readJson(request, 256)).success) return json({ error: "Invalid request." }, 422);
    return json(revealed.parse(await workspaceRequest(`${PATH}/${id}/reveal`, {}, "POST")));
  } catch (error) {
    if (error instanceof ApiError) return json({ error: "Invalid request." }, error.status);
    if (error instanceof WorkspaceRequestError && error.status === 404) return json({ error: gone }, 404);
    if (error instanceof WorkspaceRequestError && error.status === 403) return json({ error: "This password can’t be shown." }, 403);
    return json({ error: "OMA couldn’t open this password. Check that OMA is running, then try again." }, 503);
  }
}
