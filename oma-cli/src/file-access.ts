/**
 * Whether a file or folder is only ours. Linux and macOS say it with an owner and a mode, and OMA checks both at each use.
 *
 * Windows has neither: every file there has owner 0 and a mode that only knows "read-only". Only OMA Desktop runs on it, and there the
 * access list of OMA's own folder decides (`claimFolder` in `windows.ts`): the helper sets it before anything else, everything below
 * inherits it, and nothing starts without it. What Windows can still say for each file is asked as before: that it is a real file or
 * folder and no link, how many names it has, and how large it is.
 */
import { chmodSync, constants, lstatSync, openSync } from 'node:fs';

export const onWindows = process.platform === 'win32';
/** 0 on Windows, as each file there says too. */
export const currentUser = () => process.geteuid?.() ?? 0;

type Entry = { mode: number | bigint };
export const hasMode = ({ mode }: Entry, ...modes: number[]) => onWindows || modes.includes(Number(mode) & 0o7777);
/** Neither the group nor anybody else may change it. */
export const onlyOwnerWrites = ({ mode }: Entry) => onWindows || !(Number(mode) & 0o022);
/** On Windows a mode would only make the file read-only, and then nobody can replace it. */
export const setMode = (path: string, mode: number) => { if (!onWindows) chmodSync(path, mode); };

/** Opens the file itself, never what a link at this path names. */
export function openReal(path: string, flags: number, mode?: number) {
  if (!onWindows) return openSync(path, flags | constants.O_NOFOLLOW | constants.O_NONBLOCK, mode);
  // Windows has no flag for it. Nobody but this account can put a link here after the look: that is what the access list is for.
  if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) throw Object.assign(new Error(`${path} is a link.`), { code: 'ELOOP' });
  return openSync(path, flags, mode);
}
