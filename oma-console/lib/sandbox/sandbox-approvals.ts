/**
 * What agents ask the owner from inside the session sandbox: a risky campaign action, or a change to the host that
 * Maintenance wants. Both come in one shape, whichever service holds them. Shared by the server and the browser.
 */

import { z } from "zod";

/** Who holds the request and runs it: the broker (campaign actions) or the host service (Maintenance's changes). */
export const sandboxSource = z.enum(["campaign", "host"]);
export type SandboxSource = z.infer<typeof sandboxSource>;

export const sandboxApprovalId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

// Control and text-direction characters can make a sentence read differently from what it says. An agent chose some of
// these words, so such characters are written out instead.
const hidden = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;
const words = z.string().transform((value) => value.replace(hidden, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`).trim());
/** A time as ISO text, or as seconds or milliseconds since 1970. */
const time = z.union([
  z.iso.datetime({ offset: true }),
  z.number().positive().transform((value) => new Date(value < 1e11 ? value * 1000 : value).toISOString()),
]);

export const sandboxState = z.enum(["pending", "running", "done", "failed", "refused", "expired", "unknown"]);
export type SandboxState = z.infer<typeof sandboxState>;

export const sandboxApproval = z.object({
  id: sandboxApprovalId,
  agent: words,
  campaign_id: words.nullish(),
  /** The app or campaign it happens to. `campaign_id` is the asking agent's own campaign, so the Default agent has none. */
  target: words.nullish(),
  action: words,
  summary: words.pipe(z.string().min(1)),
  details: z.array(words).nullish(),
  irreversible: z.boolean(),
  created_at: time,
  expires_at: time,
  state: sandboxState,
  result: words.nullish(),
}).transform((item) => ({
  id: item.id, agent: item.agent, target: item.target || item.campaign_id || null,
  action: item.action, summary: item.summary, details: (item.details ?? []).filter(Boolean), irreversible: item.irreversible,
  createdAt: item.created_at, expiresAt: item.expires_at, state: item.state, result: item.result || null,
}));

export type SandboxApproval = z.infer<typeof sandboxApproval> & { source: SandboxSource };
export type SandboxApprovals = {
  items: SandboxApproval[];
  /** Requests that may be waiting but can't be shown. */
  errors: string[];
};

export const noSandboxApprovals: SandboxApprovals = { items: [], errors: [] };

/** The word the owner types before something that can't be undone: the campaign or the app it happens to. */
export const confirmWord = (item: Pick<SandboxApproval, "target">) => item.target || "approve";

export const expired = (item: Pick<SandboxApproval, "expiresAt">, now: number) => Date.parse(item.expiresAt) <= now;
