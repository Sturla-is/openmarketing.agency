/** Free ports on this computer only. The last ones are used again when they are free, so OMA keeps its address. */
import { randomInt } from 'node:crypto';
import { createServer } from 'node:net';
import { readJson, writeJson } from './files';
import { portNames, type Ports } from './protocol';

// Above the two ports the sandbox takes (20000-31999, oma-cli's sandbox-runtime.ts) and below what systems hand out themselves.
const first = 32_000, last = 49_000;

export const isFree = (port: number) => new Promise<boolean>(resolve => {
  const server = createServer();
  server.once('error', () => resolve(false));
  server.listen({ host: '127.0.0.1', port, exclusive: true }, () => server.close(() => resolve(true)));
});

export async function choosePorts(file: string, free = isFree): Promise<Ports> {
  const before = readJson<Partial<Ports>>(file, {}), taken = new Set<number>(), found = {} as Ports;
  for (const name of portNames) {
    const old = before[name];
    let port = Number.isInteger(old) && old! >= first && old! < last ? old! : randomInt(first, last);
    for (let tries = 0; taken.has(port) || !await free(port); tries++) {
      if (tries > 200) throw new Error('No free local port.');
      port = randomInt(first, last);
    }
    taken.add(port);
    found[name] = port;
  }
  writeJson(file, found);
  return found;
}
