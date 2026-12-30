// Runs first in every Node program of a session (NODE_OPTIONS). The session may only listen on 127.0.0.1, on the ports in
// OMA_LOCAL_PORTS ("20000-20015"), so whoever asks for any port gets one of those, and whoever asks for all addresses gets
// that one. The system's service for names is closed too, so `localhost` is answered here. And a headless Chromium that a
// program brings itself, as Playwright does, hears of the web proxy: on a Mac it doesn't look for it in the environment.
'use strict';
const { ChildProcess } = require('node:child_process');
const dns = require('node:dns');
const net = require('node:net');
const path = require('node:path');

const HOST = '127.0.0.1';
const BROWSERS = ['chrome-headless-shell', 'headless_shell'];
const PROXY = '--proxy-server=';
const [first, last] = (process.env.OMA_LOCAL_PORTS ?? '').split('-').map(Number);

/** One that nobody listens on. It begins at another one in every program: two may ask at the same time. */
function freePort() {
  const count = last - first + 1;
  for (let n = 0; n < count; n++) {
    const port = first + ((process.pid + n) % count);
    const probe = net._createServerHandle(HOST, port, 4);
    if (typeof probe === 'number') continue;
    const taken = probe.listen(1);
    probe.close();
    if (!taken) return port;
  }
  return first; // the program hears that it is in use
}

if (last) {
  const { listen } = net.Server.prototype;
  net.Server.prototype.listen = function (...args) {
    const [asked, done] = net._normalizeArgs(args);
    const port = typeof args[0] === 'function' ? 0 : Number(asked.port ?? 0);
    const named = asked === args[0]; // listen({ port, host, ... }), else listen(port, host, backlog)
    if (asked.path || (named && !('port' in asked)) || !(port === 0 || (port >= first && port <= last))) return listen.apply(this, args);
    const backlog = named ? asked.backlog : args.slice(1).find((arg) => typeof arg === 'number');
    const host = [undefined, null, '', '0.0.0.0', '::'].includes(asked.host) ? HOST : asked.host;
    return listen.call(this, { ...asked, port: port || freePort(), host, backlog }, ...(done ? [done] : []));
  };

  const isLocal = (name) => typeof name === 'string' && /^localhost\.?$/i.test(name);
  for (const names of [dns, dns.promises]) {
    const { lookup } = names;
    names.lookup = Object.defineProperties(
      function (name, ...rest) {
        return lookup.call(this, isLocal(name) ? HOST : name, ...rest);
      },
      Object.getOwnPropertyDescriptors(lookup),
    );
  }
  require('node:module').syncBuiltinESMExports();

  const { spawn } = ChildProcess.prototype;
  ChildProcess.prototype.spawn = function (options) {
    const { file, args } = options ?? {};
    const proxy = process.env.HTTPS_PROXY;
    if (proxy && BROWSERS.includes(path.basename(String(file))) && Array.isArray(args) && !args.some((arg) => String(arg).startsWith(PROXY)))
      return spawn.call(this, { ...options, args: [args[0], PROXY + proxy, ...args.slice(1)] });
    return spawn.call(this, options);
  };
}
