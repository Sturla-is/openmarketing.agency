/**
 * Runs a program as on a Mac that never had developer tools: no Homebrew, no other apps, nothing in /usr/local, and
 * Apple's stand-ins for git, python3, clang and the like can't start (on a clean Mac each opens a dialog that offers to
 * install the Command Line Tools). The payload can't be written to, and macOS refuses every signal to a program outside.
 * Only for tests; it is not the agents' sandbox. macOS can't put one sandbox in another, so what makes its own runs without.
 */
import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { run } from './files.mjs';

const STAND_INS = ['git', 'python3', 'pip3', 'clang', 'clang++', 'cc', 'c++', 'gcc', 'g++', 'make', 'gnumake', 'ld', 'ar', 'strip', 'lipo', 'swift', 'swiftc', 'xcrun', 'xcodebuild', 'install_name_tool'];
const HIDDEN = ['/opt/homebrew', '/opt/local', '/usr/local', '/Library/Developer', '/Library/Frameworks', '/Applications', ...['Library', '.local', '.hermes', '.bun', '.cargo', '.npm', '.cache'].map(name => join(homedir(), name))];
const quoted = JSON.stringify;

export function cleanMac(payload) {
  const rules = ['(version 1)', '(allow default)', '(deny signal)', '(allow signal (target same-sandbox))',
    `(deny process-exec* ${STAND_INS.map(name => `(literal ${quoted(`/usr/bin/${name}`)})`).join(' ')})`,
    `(deny file-read* file-write* ${HIDDEN.map(folder => `(subpath ${quoted(folder)})`).join(' ')})`,
    `(deny file-write* (subpath ${quoted(realpathSync(payload))}))`];
  const offline = ['(deny network-outbound (remote ip))', '(allow network-outbound (remote ip "localhost:*"))'];
  const inside = (program, args, more = []) => ['/usr/bin/sandbox-exec', ['-p', [...rules, ...more].join('\n'), program, ...args]];
  return {
    run: (program, args, options) => run(...inside(program, args), options),
    /** Runs on until its owner stops it, without any network but this computer's own. */
    startOffline: (program, args, options) => spawn(...inside(program, args, offline), options),
  };
}
