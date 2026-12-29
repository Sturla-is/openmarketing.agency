/**
 * The accounts OMA keeps a password for, as Settings → Passwords lists them. The list never holds a password: the owner
 * asks for one at a time, and `revealPassword` fetches it then.
 */

export const accountKinds = ["directory", "mailbox", "app", "product"] as const;
export type AccountKind = (typeof accountKinds)[number];
export type SavedAccount = {
  id: string; kind: AccountKind; name: string; site: string | null; identifier: string;
  madeBy: "oma" | "you" | "oma-reset" | "install"; createdAt: string | null; changedAt: string | null;
  /** A reset is under way and the site hasn't confirmed it. */
  resetPending: boolean;
  /** The password from before that reset is still kept. */
  hasPrevious: boolean;
  revealable: boolean;
  /** Where a password that can't be shown is changed. */
  changeHref?: string;
};
export type SavedAccounts = {
  accounts: SavedAccount[];
  /** What couldn't be read, by the part of OMA that holds it; the rest is still listed. */
  unavailable: { source: string; message: string }[];
  /** Accounts with data the Console couldn't read. */
  skipped: number;
  /** Set when nothing could be read at all. */
  error?: string;
};
export type RevealedPassword = { password: string; previousPassword: string | null };

/** Safe in a path as it is: no slash, no percent sign, and never "..". */
export const savedAccountId = /^[A-Za-z0-9][A-Za-z0-9._:~-]{0,199}$/;

export const madeByWords: Record<SavedAccount["madeBy"], string> = {
  oma: "OMA made the password", you: "You gave OMA the password", "oma-reset": "OMA reset the password through the listing inbox",
  install: "Made when the app was installed",
};

/** When the password last changed, or when the account was made if it never did. */
export function lastChanged({ changedAt, createdAt }: Pick<SavedAccount, "changedAt" | "createdAt">) {
  const at = changedAt ?? createdAt;
  if (!at) return null;
  const day = new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  return { at, text: `${changedAt ? "Last changed" : "Saved"} ${day}` };
}

/** Why a password couldn't be fetched, in words to show. `signIn` when the session is over. */
export class RevealError extends Error {
  constructor(message: string, readonly signIn = false) { super(message); }
}

const failed = "Couldn’t get the password. Try again in a moment.";

/** Fetches one account's password. Keep the result in memory only, and drop it when it is hidden. */
export async function revealPassword(id: string, signal: AbortSignal): Promise<RevealedPassword> {
  const response = await fetch(`/api/settings/passwords/${id}`, {
    method: "POST", credentials: "same-origin", cache: "no-store", redirect: "error", signal,
    headers: { "Content-Type": "application/json" }, body: "{}",
  }).catch(() => null);
  const body = await response?.json().catch(() => null) as { password?: unknown; previousPassword?: unknown; error?: unknown } | null;
  if (response?.status === 401) throw new RevealError("You’re signed out.", true);
  if (!response?.ok || typeof body?.password !== "string") throw new RevealError(typeof body?.error === "string" ? body.error : failed);
  return { password: body.password, previousPassword: typeof body.previousPassword === "string" ? body.previousPassword : null };
}
