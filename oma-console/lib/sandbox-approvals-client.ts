/** Reads and answers the session sandbox's requests from the browser. */

import { z } from "zod";

import { sandboxSource, sandboxState, type SandboxApproval, type SandboxApprovals } from "./sandbox-approvals";

const requests: z.ZodType<SandboxApprovals> = z.object({
  items: z.array(z.object({
    id: z.string(), source: sandboxSource, agent: z.string(), target: z.string().nullable(),
    action: z.string(), summary: z.string(), details: z.array(z.string()), irreversible: z.boolean(), createdAt: z.string(),
    expiresAt: z.string(), state: sandboxState, result: z.string().nullable(),
  })),
  errors: z.array(z.string()),
});
const failure = z.object({ error: z.string().min(1) });
const unsure = "Couldn’t reach OMA to confirm your answer. Check the request’s state before you answer again.";
const signedOut = "You’re signed out. Sign in again, then answer.";

// The Console sends a signed-out request to the sign-in page; "manual" stops there instead of reading that page.
const options = { credentials: "same-origin", cache: "no-store", redirect: "manual" } as const;

export const requestKey = (item: Pick<SandboxApproval, "source" | "id">) => `${item.source}/${item.id}`;

/** The requests as they are now, or null when they can't be read. */
export async function readSandboxRequests(): Promise<SandboxApprovals | null> {
  try {
    const response = await fetch("/api/approvals/sandbox", options);
    return response.ok ? requests.parse(await response.json()) : null;
  } catch {
    return null;
  }
}

const sending = new Set<string>();

/**
 * Sends one answer. While it is on its way, another one for the same request does nothing and returns null, so a double
 * click counts once. An answer that failed says why; the caller then reads the request again, never sends it again.
 */
export async function answerSandboxRequest(item: Pick<SandboxApproval, "source" | "id">, approve: boolean, confirm?: string,
): Promise<{ error?: string } | null> {
  const key = requestKey(item);
  if (sending.has(key)) return null;
  sending.add(key);
  try {
    const response = await fetch(`/api/approvals/sandbox/${item.source}/${encodeURIComponent(item.id)}`, {
      ...options, method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ approve, ...(confirm !== undefined && { confirm }) }),
    });
    if (response.ok) return {};
    if (response.type === "opaqueredirect" || response.status === 401) return { error: signedOut };
    const said = failure.safeParse(await response.json().catch(() => null));
    return { error: said.success ? said.data.error : unsure };
  } catch {
    return { error: unsure };
  } finally {
    sending.delete(key);
  }
}
