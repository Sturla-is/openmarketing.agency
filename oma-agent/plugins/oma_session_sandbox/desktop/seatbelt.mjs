// Asks the pinned @anthropic-ai/sandbox-runtime for the Seatbelt profile of one session.
// Reads {package, version, read, write, deny, ports, sockets} on stdin. Prints the command it would run, as JSON.
// It only writes text: seatbelt.py checks it and starts the session.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ask = JSON.parse(readFileSync(0, 'utf8'));
const { version } = JSON.parse(readFileSync(path.join(ask.package, 'package.json'), 'utf8'));
if (version !== ask.version) throw new Error(`sandbox-runtime is version ${version}, not ${ask.version}`);

const file = path.join(ask.package, 'dist', 'sandbox', 'macos-sandbox-utils.js');
const { wrapCommandWithSandboxMacOS } = await import(pathToFileURL(file).href);
const command = wrapCommandWithSandboxMacOS({
  command: 'oma',
  binShell: '/bin/bash',
  readConfig: { denyOnly: ['/'], allowWithinDeny: ask.read },
  writeConfig: { allowOnly: ask.write, denyWithinAllow: ask.deny },
  needsNetworkRestriction: true,
  allowLocalPorts: ask.ports, // only outgoing. The package's own proxy setting would let a session listen there too
  allowLocalBinding: false,
  allowUnixSockets: ask.sockets,
  allowAppleEvents: false,
  enableWeakerNetworkIsolation: false,
  allowPty: false, // it would open the owner's Terminal windows too
});
process.stdout.write(JSON.stringify({ command }));
