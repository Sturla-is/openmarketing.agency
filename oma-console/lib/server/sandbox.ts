/** Talks to the host app manager about the session sandbox, with the Console's operator key. */

import { readFile } from "node:fs/promises";
import { z } from "zod";

import type { SandboxStatus } from "../sandbox";
import { ApiError } from "./common/api-error";
import { readText } from "./http";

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
const hostStatus = z.object({ enabled: z.boolean(), available: z.boolean().optional(), reason: z.string().max(2000).nullish() });

/** Whether agents' commands run in the sandbox. Read-only: the switch is `oma sandbox` on the host. */
export async function readSandbox(): Promise<SandboxStatus> {
  try {
    const { enabled, available, reason } = hostStatus.parse(await hostRequest("/sandbox"));
    if (available === false) return { state: "unavailable", ...(reason && { reason }) };
    return { state: enabled ? "on" : "off" };
  } catch {
    return { state: "unknown" };
  }
}
