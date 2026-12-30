/**
 * Runs a program as on a Mac that never had developer tools: no Homebrew, no other apps, nothing in /usr/local, and
 * Apple's stand-ins for git, python3, clang and the like can't start (on a clean Mac each opens a dialog that offers to
 * install the Command Line Tools). The payload can't be written to, and macOS refuses every signal to a program outside.
 * Only for tests; it is not the agents' sandbox. macOS can't put one sandbox in another, so what makes its own runs without.
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

import { run } from './files.mjs';

const STAND_INS = ['git', 'python3', 'pip3', 'clang', 'clang++', 'cc', 'c++', 'gcc', 'g++', 'make', 'gnumake', 'ld', 'ar', 'strip', 'lipo', 'swift', 'swiftc', 'xcrun', 'xcodebuild', 'install_name_tool'];
const HIDDEN = ['/opt/homebrew', '/opt/local', '/usr/local', '/Library/Developer', '/Library/Frameworks', '/Applications', ...['Library', '.local', '.hermes', '.bun', '.cargo', '.npm', '.cache'].map(name => join(homedir(), name))];
const quoted = JSON.stringify;

/** Which program wanted to start which stand-in, from macOS's own log (`log show`) of the refusals with the text `mark`. */
export function refusals(log, mark) {
  const lines = log.split('\n');
  const found = lines.flatMap((line, i) => {
    const [, who, , what] = /Sandbox: (.+)\((\d+)\) deny\(\d+\) process-exec\*? (\S+)/.exec(line) ?? [];
    return what && (line.includes(mark) || lines[i + 1]?.includes(mark)) ? [`${who} wanted ${what}`] : [];
  });
  return [...new Set(found)];
}

export function cleanMac(payload) {
  const mark = `oma-clean-mac-${randomUUID()}`, began = Date.now();
  const rules = ['(version 1)', '(allow default)', '(deny signal)', '(allow signal (target same-sandbox))',
    `(deny process-exec* (with message ${quoted(mark)}) ${STAND_INS.map(name => `(literal ${quoted(`/usr/bin/${name}`)})`).join(' ')})`,
    `(deny file-read* file-write* ${HIDDEN.map(folder => `(subpath ${quoted(folder)})`).join(' ')})`,
    `(deny file-write* (subpath ${quoted(realpathSync(payload))}))`];
  const offline = ['(deny network-outbound (remote ip))', '(allow network-outbound (remote ip "localhost:*"))'];
  const inside = (program, args, more = []) => ['/usr/bin/sandbox-exec', ['-p', [...rules, ...more].join('\n'), program, ...args]];
  return {
    run: (program, args, options) => run(...inside(program, args), options),
    /** Both run on until their owner stops them. The second has no network but this computer's own. */
    start: (program, args, options) => spawn(...inside(program, args), options),
    startOffline: (program, args, options) => spawn(...inside(program, args, offline), options),
    /** What wanted a developer tool of Apple so far. On a clean Mac each of these opens Apple's dialog, whatever the program does then. */
    async refused() {
      await wait(2000); // the log gets it a moment later
      return refusals(await run('/usr/bin/log', ['show', '--style', 'compact', '--last', `${Math.ceil((Date.now() - began) / 60_000) + 1}m`, '--predicate', `eventMessage CONTAINS ${quoted(mark)}`]), mark);
    },
  };
}
