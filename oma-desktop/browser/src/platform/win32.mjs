/** Windows comes later. Until its closed launch exists the browser must not start there, so nothing here pretends to work. */

import { dirname, join } from 'node:path';

export function closed() {
  throw new Error("OMA's browser can't be closed off from the local network on Windows yet, so it doesn't start.");
}
export const bringToFront = async () => {};
export const hide = async () => {};
export const browserPid = async () => undefined;
// A job object will end the browser with its server there. Until then nothing is known to be ours.
export const processes = async () => [];
export const executable = (folder) => join(folder, 'camoufox.exe');
export const folderOf = (program) => dirname(program);
