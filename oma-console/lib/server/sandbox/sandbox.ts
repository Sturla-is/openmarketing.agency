/** Talks to the host app manager about the session sandbox, with the Console's operator key. */

import { readFile } from "node:fs/promises";
import { z } from "zod";

import { sandboxStatus, type SandboxStatus } from "@/lib/sandbox/sandbox";
import { ApiError } from "@/lib/server/shared/api-error";
import { json, readJson, readText, sameOriginPost } from "@/lib/server/shared/http";

/** The service doesn't have this, because there is no host app manager here or it is older. */
export class Missing extends Error {}

/** One JSON request to the host app manager. A refusal throws its status only; its words are for the host's log. */
export async function hostRequest(path: string, body?: object): Promise<unknown> {
  const address = process.env.OMA_APP_MANAGER_URL?.trim();
  const keyFile = process.env.OMA_APP_MANAGER_API_KEY_FILE?.trim();
  if (!address || !keyFile) throw new Missing();
  const failed = (status: number) => new ApiError(status, "The host app manager didn’t answer this request.");
  const url = URL.parse(address);
  const key = await readFile(keyFile, "utf8").then((text) => text.trim(), () => "");
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password || url.pathname !== "/" || url.search
      || url.hash || !/^[a-f0-9]{64}$/.test(key)) throw failed(503);
  const response = await fetch(url.origin + path, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${key}`, Accept: "application/json", ...(body && { "Content-Type": "application/json" }) },
    body: body && JSON.stringify(body), cache: "no-store", redirect: "error", signal: AbortSignal.timeout(body ? 60_000 : 5_000),
  }).catch(() => { throw failed(503); });
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw failed(response.status);
  }
  return JSON.parse(await readText(response, 1024 * 1024));
}

/** What `startNativeAppManager` in oma-cli answers: `available` is false when the switch is on but the sandbox doesn't run. */
const hostStatus = z.object({ enabled: z.boolean(), available: z.boolean().optional(), reason: z.string().max(2000).nullish(),
  editable: z.boolean().optional(), operation: sandboxStatus.shape.operation.nullable() });

function shown(answer: unknown): SandboxStatus {
  const { enabled, available, reason, editable, operation } = hostStatus.parse(answer);
  const rest = { ...(editable && { editable }), ...(operation && { operation }) };
  if (available === false) return { state: "unavailable", ...(reason && { reason }), ...rest };
  return { state: enabled ? "on" : "off", ...rest };
}

/** Whether agents' commands run in the sandbox, and how a change made here is going. */
export async function readSandbox(): Promise<SandboxStatus> {
  try {
    return shown(await hostRequest("/sandbox"));
  } catch {
    return { state: "unknown" };
  }
}

const refusals: Record<number, string> = {
  403: "The host operator turned off sandbox changes from the Console. Run oma sandbox on the host.",
  404: "This host can’t switch the sandbox from here. Run oma sandbox enable or oma sandbox disable on it.",
  429: "OMA is busy with another change. Try again in a minute.",
};

/** Settings → Agents: reads and switches the sandbox. Only the signed-in owner; no agent and no AI client can do this. */
export async function sandboxResponse(request: Request, session: () => Promise<{ id: string } | null>) {
  if (!await session()) return json({ error: "Sign in to manage the sandbox." }, 401);
  if (new URL(request.url).search) return json({ error: "This endpoint doesn’t take query parameters." }, 422);
  if (request.method === "GET" || request.method === "HEAD") return json(await readSandbox());
  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
  if (!sameOriginPost(request)) return json({ error: "Change the sandbox from Settings." }, 403);
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return json({ error: "Send an application/json request." }, 415);
  }
  try {
    const input = z.strictObject({ enabled: z.boolean() }).safeParse(await readJson(request, 256));
    if (!input.success) return json({ error: "Choose whether the sandbox is on." }, 422);
    return json(shown(await hostRequest("/sandbox", input.data)));
  } catch (error) {
    const status = error instanceof Missing ? 404 : error instanceof ApiError ? error.status : 503;
    return json({ error: refusals[status] ?? "The host didn’t answer. Check that OMA is running, then try again." }, refusals[status] ? status : 503);
  }
}
