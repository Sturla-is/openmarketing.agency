/**
 * The browser's only way out: a local port that passes bytes to OMA's web proxy and adds the proxy's token.
 *
 * The same idea as the gate container of the server version (`oma-cli/src/camofox-gate.ts`). The browser never holds
 * the token. The proxy ends a connection after one plain request, and a tunnel has one head, so the first head is the
 * only one. `access.json` is read each time, because a restarted broker writes a new one. Without it nothing passes.
 */

import { readFile } from 'node:fs/promises';
import { connect, createServer } from 'node:net';

const MAX_LINE = 65_536;

const join = (client, there) => {
  client.on('error', () => there.destroy()); there.on('error', () => client.destroy());
  client.on('close', () => there.destroy()); there.on('close', () => client.destroy());
  client.pipe(there).pipe(client);
};

/** @param {string} accessFile the broker's `access.json`: `{"token", "port"}` */
export function createGate(accessFile) {
  return createServer({ allowHalfOpen: true }, (client) => {
    let head = Buffer.alloc(0);
    const failed = () => client.destroy();
    client.on('error', failed);
    client.on('data', function read(data) {
      head = Buffer.concat([head, data]);
      const end = head.indexOf('\r\n') + 2;
      if (end < 2) return void (head.length > MAX_LINE && client.destroy());
      client.off('data', read);
      client.pause();
      readFile(accessFile, 'utf8').then(JSON.parse).then(({ token, port }) => {
        // A client that has gone meanwhile would never close what is opened for it.
        if (client.destroyed || typeof token !== 'string' || !Number.isInteger(port)) return client.destroy();
        const there = connect({ host: '127.0.0.1', port, allowHalfOpen: true });
        const login = Buffer.from(`camofox:${token}`).toString('base64');
        there.write(Buffer.concat([head.subarray(0, end), Buffer.from(`Proxy-Authorization: Basic ${login}\r\n`), head.subarray(end)]));
        client.off('error', failed);
        join(client, there);
      }).catch(failed);
    });
  });
}

/** Listens on this computer only. Resolves to the port. */
export const listen = (server, port = 0) => new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(port, '127.0.0.1', () => { server.off('error', reject); resolve(server.address().port); });
});
