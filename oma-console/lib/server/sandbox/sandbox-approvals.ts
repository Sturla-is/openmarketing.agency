/**
 * Requests from the session sandbox that wait for the owner. Campaign actions come through the Workspace API; changes to
 * the host come through the host app manager, with the Console's operator key. Only a person signed in to the Console can
 * answer: no MCP tool covers this, and an agent's keys don't open it.
 */

import { z } from "zod";

import {
  confirmWord, expired, noSandboxApprovals, sandboxApproval, sandboxApprovalId, sandboxSource, type SandboxApproval,
  type SandboxApprovals, type SandboxSource,
} from "@/lib/sandbox/sandbox-approvals";
import { workspaceConfigured, workspaceRequest, WorkspaceRequestError } from "@/lib/server/agent/agent-workspace";
import { plain } from "@/lib/server/desktop/plain";
import { ApiError } from "@/lib/server/shared/api-error";
import { json, readJson, sameOriginPost } from "@/lib/server/shared/http";
import { hostRequest, Missing, readSandbox } from "./sandbox";

const paths: Record<SandboxSource, string> = { campaign: "/workspace/sandbox/approvals", host: "/broker/approvals" };
const unreadable: Record<SandboxSource, string> = {
  campaign: "Couldn’t check whether agents asked to change a campaign. Reload the page to try again.",
  host: "Couldn’t check whether Maintenance asked to change the host. Reload the page to try again.",
};
const GONE = "This request isn’t there any more.";
const ANSWERED = "This request was already answered.";
const UNSURE = "OMA couldn’t confirm your answer. Check the request’s state before you answer again.";

/** One request to the service that holds the approvals; a failure carries the status it answered with. */
async function ask(source: SandboxSource, path = "", body?: object): Promise<unknown> {
  if (source === "host") return hostRequest(paths.host + path, body);
  if (!workspaceConfigured()) throw new Missing();
  try {
    return await workspaceRequest(paths.campaign + path, body, body ? "POST" : "GET");
  } catch (error) {
    if (error instanceof WorkspaceRequestError) throw new ApiError(error.status, error.message);
    throw error;
  }
}

async function list(source: SandboxSource): Promise<{ items: SandboxApproval[]; skipped: number }> {
  const { approvals } = z.object({ approvals: z.array(z.unknown()) }).parse(await ask(source));
  const items = approvals.flatMap((value) => {
    const parsed = sandboxApproval.safeParse(value);
    return parsed.success ? [{ ...parsed.data, source }] : [];
  });
  return { items, skipped: approvals.length - items.length };
}

// Whether this Console has seen the sandbox in use. A service that can't be read is only worth a line on the page then:
// with the sandbox off, nobody waits for an answer.
let used = false;

/** Every request, those still waiting first and the newest answers after them. It never throws. */
export async function readSandboxApprovals(): Promise<SandboxApprovals> {
  const parts = await Promise.all(sandboxSource.options.map(async (source): Promise<SandboxApprovals> => {
    try {
      const { items, skipped } = await list(source);
      return { items, errors: skipped ? [`${skipped} ${skipped === 1 ? "request has" : "requests have"} data OMA couldn’t read, so you can’t answer ${skipped === 1 ? "it" : "them"} here.`] : [] };
    } catch (error) {
      if (error instanceof Missing || (error instanceof ApiError && error.status === 404)) return noSandboxApprovals;
      return { items: [], errors: [plain(unreadable[source], error)] };
    }
  }));
  const open = (item: SandboxApproval) => item.state === "pending" || item.state === "running";
  const errors = parts.flatMap((part) => part.errors);
  if (parts.some((part) => part.items.length)) used = true;
  else if (errors.length) {
    const { state } = await readSandbox();
    if (state !== "unknown") used = state !== "off";
  }
  const items = parts.flatMap((part) => part.items).sort((a, b) => Number(open(b)) - Number(open(a))
    || (open(a) ? Date.parse(a.createdAt) - Date.parse(b.createdAt) : Date.parse(b.createdAt) - Date.parse(a.createdAt)));
  return { items, errors: used ? errors : [] };
}

type Session = () => Promise<{ id: string } | null>;
const answer = z.strictObject({ approve: z.boolean(), confirm: z.string().max(256).optional() });

/** GET: the requests. */
export async function sandboxApprovalsResponse(request: Request, session: Session) {
  if (!await session()) return json({ error: "Sign in to see what your agents ask." }, 401);
  if (new URL(request.url).search) return json({ error: "This endpoint doesn’t take query parameters." }, 422);
  return json(await readSandboxApprovals());
}

/**
 * POST: the owner's answer to one request. What can't be undone also needs the name of the campaign or app in `confirm`.
 * The service that holds the request runs it once; this only refuses early what it can already see is over.
 */
export async function sandboxAnswerResponse(request: Request, source: string, id: string, session: Session) {
  if (!await session()) return json({ error: "Sign in to answer your agents." }, 401);
  if (!sameOriginPost(request)) return json({ error: "Answer this from Approvals in the Console." }, 403);
  if (new URL(request.url).search) return json({ error: "This endpoint doesn’t take query parameters." }, 422);
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return json({ error: "Send an application/json request." }, 415);
  }
  const from = sandboxSource.safeParse(source);
  if (!from.success || !sandboxApprovalId.safeParse(id).success) return json({ error: GONE }, 404);
  try {
    const input = answer.safeParse(await readJson(request, 1024));
    if (!input.success) return json({ error: "Approve or refuse the request." }, 422);
    const { approve, confirm } = input.data;
    const item = (await list(from.data)).items.find((entry) => entry.id === id);
    if (!item) return json({ error: GONE }, 404);
    if (item.state === "expired" || (item.state === "pending" && expired(item, Date.now()))) {
      return json({ error: "This request expired. The agent has to ask again." }, 409);
    }
    if (item.state !== "pending") return json({ error: ANSWERED }, 409);
    if (approve && item.irreversible && confirm !== confirmWord(item)) {
      return json({ error: `This can’t be undone. Type ${confirmWord(item)} to approve it.` }, 422);
    }
    await ask(from.data, `/${id}`, { approve });
    return json({ answered: true });
  } catch (error) {
    if (error instanceof Missing) return json({ error: GONE }, 404);
    if (error instanceof ApiError) {
      if (error.status === 404) return json({ error: GONE }, 404);
      // The Workspace says in OMA's own words why the broker didn't take the answer.
      if (error.status === 409) return json({ error: source === "campaign" ? error.detail : ANSWERED }, 409);
      if (error.status === 403) return json({ error: "This server’s settings don’t allow answering here." }, 403);
      if (error.status === 429) return json({ error: "OMA is busy with other requests. Try again in a minute." }, 429);
      if (error.status === 400 || error.status === 413) return json({ error: "Approve or refuse the request." }, error.status);
    }
    return json({ error: UNSURE }, 503);
  }
}
