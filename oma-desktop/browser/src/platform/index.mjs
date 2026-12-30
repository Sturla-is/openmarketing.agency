/**
 * What differs between systems, behind one small interface. Everything else in this folder runs on both.
 *
 *   closed(launch)      The command that runs `launch.command` with no network but one local port, and with only the
 *                       named folders. Throws when this system can't do that: the browser then doesn't start.
 *   bringToFront(pid)   Puts the windows of a process we started in front of the person.
 *   hide(pid)           Hides them; the pages keep running.
 *   browserPid(pid)     The browser started by the server process `pid`, or undefined.
 *   processes()         Every process as { pid, parent, started, program }, for `processes.mjs`. Empty when that isn't certain.
 *   executable(folder)  The browser program in an unpacked Camoufox folder, and folderOf(program) the other way.
 *
 * @typedef {{ command: string, args: string[], listen: number, gate: number, reads: string[], writes: string[], window: boolean }} Launch
 */

import * as darwin from './darwin.mjs';
import * as win32 from './win32.mjs';

const systems = { darwin, win32 };

export function platform(name = process.platform) {
  const system = systems[name];
  if (!system) throw new Error(`OMA's browser doesn't run on ${name} yet.`);
  return system;
}
