/** macOS: a Seatbelt profile around the browser's server and the browser itself. */

import { execFile } from 'node:child_process';
import { dirname, join } from 'node:path';
import { parse } from '../processes.mjs';

const text = JSON.stringify; // Seatbelt reads the same quotes and backslashes
const folders = (list) => list.map((path) => `(subpath ${text(path)})`).join(' ');

// What a Mac program needs to run at all. Reading names and sizes stays possible everywhere; contents don't.
const SYSTEM = ['/usr', '/bin', '/sbin', '/System', '/Library', '/private/etc', '/private/var/db', '/private/var/select', '/dev'];
// Services that would open a web address, start a program or read the keychain for the browser, outside this profile.
const HELPERS = ['com.apple.coreservices.appleevents', 'com.apple.nsurlsessiond', 'com.apple.nsurlstorage-cache', 'com.apple.dnssd.service',
  'com.apple.SecurityServer', 'com.apple.securityd.xpc', 'com.apple.security.agent', 'com.apple.networkserviceproxy'];

/**
 * The kernel applies the profile to the server, the browser and every process they start, so a page can't get around it
 * with WebRTC, a plugin or a flaw in the browser. macOS can't put one sandbox in another, so Firefox's own page
 * sandboxes are off inside (`environment`), and the file rules here take their place.
 *
 * A later rule wins over an earlier one only when both name the same operation (`file-read*` doesn't undo
 * `file-read-data`), so allow and deny name the same ones here. One example: a `deny process-info-setcontrol` of its own
 * stays in force for the browser itself, and then every page crashes in which a WebAssembly program fails, Google's sign-in too.
 */
export function profile({ listen, gate, reads, writes, window }) {
  return `(version 1)
(allow default)
(deny appleevent-send file-mount job-creation lsopen mach-priv-task-port mach-task-name network* signal)
(deny mach-lookup ${[...HELPERS, ...(window ? [] : ['com.apple.pasteboard.1'])].map((name) => `(global-name ${text(name)})`).join(' ')})
(deny file-ioctl (regex #"^/dev/bpf"))
(allow signal mach-priv-task-port mach-task-name (target same-sandbox))
(deny process-info*)
(allow process-info* (target same-sandbox))
(deny file-read* file-write* (subpath "/"))
(allow file-read-metadata)
(allow file-read* (literal "/") ${folders([...SYSTEM, ...reads, ...writes])})
(allow file-write* ${folders(writes)} (literal "/dev/null") (literal "/dev/zero") (literal "/dev/dtracehelper") (literal "/dev/tty"))
(deny file-read* file-write* (subpath "/Library/Keychains") (subpath "/private/var/db/dslocal"))
(allow network-bind network-inbound (local ip "localhost:${listen}"))
(allow network-outbound (remote ip "localhost:${gate}"))
`;
}

export function closed(launch) {
  return { command: '/usr/bin/sandbox-exec', args: ['-p', profile(launch), launch.command, ...launch.args], environment: {
    MOZ_DISABLE_CONTENT_SANDBOX: '1', MOZ_DISABLE_RDD_SANDBOX: '1', MOZ_DISABLE_SOCKET_PROCESS_SANDBOX: '1',
    MOZ_DISABLE_GMP_SANDBOX: '1', MOZ_DISABLE_UTILITY_SANDBOX: '1' } };
}

const run = (command, args) => new Promise((resolve) =>
  execFile(command, args, { timeout: 10_000 }, (error, stdout) => resolve(error ? '' : stdout)));

// Through AppKit, which needs no permission from the person. Telling the app with an Apple Event would ask for one.
const tell = (pid, what) => run('/usr/bin/osascript', ['-l', 'JavaScript', '-e',
  `ObjC.import('AppKit'); const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(${Number(pid)}); ${what}`]);

export const bringToFront = (pid) => tell(pid, 'app.unhide; app.activateWithOptions(3)');
export const hide = (pid) => tell(pid, 'app.hide');

export async function browserPid(pid) {
  const [first] = (await run('/usr/bin/pgrep', ['-P', String(Number(pid)), 'camoufox'])).split('\n');
  return Number(first) || undefined;
}

/** Read only. An error is an empty list, which proves nothing about any process. Paths come as they are, dates always in the same words. */
export const processes = () => new Promise((resolve) => {
  try {
    execFile('/bin/ps', ['-axww', '-o', 'pid=,ppid=,lstart=,comm='], { timeout: 10_000, maxBuffer: 16 * 1024 ** 2, env: { LANG: 'C', LC_CTYPE: 'en_US.UTF-8', TZ: 'UTC' } },
      (error, stdout) => resolve(error ? [] : parse(stdout)));
  } catch { resolve([]); } // the system may refuse to start it at all
});

export const executable = (folder) => join(folder, 'Camoufox.app', 'Contents', 'MacOS', 'camoufox');
export const folderOf = (program) => dirname(dirname(dirname(dirname(program))));
