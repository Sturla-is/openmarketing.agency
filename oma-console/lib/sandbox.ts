/** The session sandbox's state, as Settings shows it. */

import { z } from "zod";

/**
 * `unavailable`: it is switched on but doesn't run, and `reason` says why. `unknown`: the host didn't say.
 */
export const sandboxStatus = z.object({
  state: z.enum(["on", "off", "unavailable", "unknown"]),
  reason: z.string().optional(),
  /** Whether the owner can switch it here. A source checkout, an older host or the host operator leaves only the command. */
  editable: z.boolean().optional(),
  /** The last change made here, also while the host works on it. */
  operation: z.object({
    enabled: z.boolean(), state: z.enum(["queued", "running", "done", "failed"]), stage: z.enum(["checking", "restarting"]),
    message: z.string().max(1000).optional(),
  }).optional(),
});
export type SandboxStatus = z.infer<typeof sandboxStatus>;

export const isSwitching = ({ operation }: SandboxStatus) => operation?.state === "queued" || operation?.state === "running";

export type SandboxAnswer = { status: SandboxStatus | null; error?: string; signedOut?: boolean };

/** Reads the state, or asks the host for a change. The status is null while the host can't answer, as during its restart. */
export async function fetchSandbox(enabled?: boolean): Promise<SandboxAnswer> {
  const response = await fetch("/api/settings/sandbox", {
    method: enabled === undefined ? "GET" : "POST", credentials: "same-origin", cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(65_000),
    ...(enabled !== undefined && { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled }) }),
  }).catch(() => null);
  const body: unknown = await response?.json().catch(() => null);
  const parsed = response?.ok ? sandboxStatus.safeParse(body) : undefined;
  if (parsed?.success) return { status: parsed.data.state === "unknown" ? null : parsed.data };
  return { status: null, signedOut: response?.status === 401,
    error: body && typeof body === "object" && "error" in body && typeof body.error === "string" ? body.error : undefined };
}
