/** Sign-ins survive a restart, a crash and the way to a window and back; the browser starts when needed and stops when idle. */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { platform } from '../../src/platform/index.mjs';
import { familyOf, signal, stillRunning } from '../../src/processes.mjs';
import { CamofoxServer } from '../../src/server.mjs';
import { asker, browserFolder, evaluate, pause, processes, skip, start } from './support.mjs';

const site = 'https://example.com/', form = 'http://late-form.example/', user = 'oma-demo__publisher', other = 'oma-demo__writer';
const signIn = (value) => `document.cookie = 'session=${value}; max-age=86400; secure'; localStorage.setItem('session', '${value}'); document.cookie`;
const signedIn = `document.cookie + '|' + localStorage.getItem('session')`;
// A WebAssembly program of one instruction that fails. The browser catches that in a way a profile can forbid by mistake.
const failing = `(async () => { const { instance } = await WebAssembly.instantiate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0,
  3, 2, 1, 0, 7, 5, 1, 1, 102, 0, 0, 10, 5, 1, 3, 0, 0, 11])); try { instance.exports.f(); } catch (error) { return error.message; } })()`;
const until = async (what, check, ms = 20_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await pause(200)) if (await check()) return;
  assert.fail(`${what} didn't happen in ${ms} ms`);
};
const tab = async (ask, userId, url = site) => (await ask('POST', '/tabs', { userId, sessionKey: 'work', url })).body.tabId;
/** Ends the browser that this server has started, without its server. */
const quit = async (server) => {
  assert.ok(await signal(familyOf(server, await processes()), 'SIGKILL', { processes }) > 0);
};
/** The browser with windows: its parts, not its server. */
const windowed = (list) => list.filter(({ command }) => command.includes('Camoufox.app/Contents/MacOS') && command.includes('/tmp-window/'));

test('starts at the first request, is only on this computer, and needs its key', { skip, timeout: 60_000 }, async () => {
  const { browser, port, running, ask, end } = await start();
  try {
    assert.equal(browser.status().state, 'idle');
    assert.equal((await (await fetch(`http://127.0.0.1:${port}/health`)).json()).ok, true, 'a browser that sleeps is healthy');
    assert.deepEqual((await ask('GET', `/tabs?userId=${user}`)).body.tabs, []);
    assert.equal((await fetch(`http://127.0.0.1:${port}/tabs?userId=${user}`)).status, 401);
    assert.equal(browser.status().state, 'idle', 'looking starts nothing');
    const page = await tab(ask, user);
    assert.equal(browser.status().state, 'running');
    assert.equal(await evaluate(ask, user, page, failing), 'unreachable executed');
    assert.equal(await evaluate(ask, user, page, 'document.domain'), 'example.com', 'the page is still there');
    const mine = await running(), pids = [process.pid, ...mine.map(({ pid }) => pid)].join(',');
    assert.ok(mine.length >= 3 && mine.every(({ command }) => command.includes('OMA_DESKTOP_RUN=live-test')), 'each has the mark by which the app finds it after a crash');
    const listening = execFileSync('/usr/sbin/lsof', ['-nP', '-a', '-p', pids, '-iTCP', '-sTCP:LISTEN', '-Fn'], { encoding: 'utf8' }).split('\n').filter((line) => line.startsWith('n'));
    assert.ok(listening.length >= 3, 'the address, the gate and Camofox listen');
    assert.deepEqual(listening.filter((line) => !line.startsWith('n127.0.0.1:')), []);
  } finally { await end(); }
  assert.deepEqual(await running(), [], 'nothing is left running');
});

test('a sign-in survives a stop, and a crash brings the browser back', { skip, timeout: 90_000 }, async () => {
  const { browser, key, servers, running, ask, end } = await start();
  try {
    await evaluate(ask, user, await tab(ask, user), signIn('one'));
    await browser.stop();
    assert.equal(browser.status().state, 'stopped');
    const { port } = await browser.start();
    const again = asker(port, key); // the address may be a new one
    assert.equal(await evaluate(again, user, await tab(again, user), signedIn), 'session=one|one');
    const crashed = servers.at(-1), before = await running();
    crashed.kill('SIGKILL');
    await until('a restart', () => servers.at(-1) !== crashed && browser.status().state === 'running');
    await until('the end of the old browser', async () => !(await running()).some(({ pid }) => before.some((old) => old.pid === pid)));
    assert.equal(await evaluate(again, user, await tab(again, user), signedIn), 'session=one|one', 'what was saved is still there');
  } finally { await end(); }
});

test('a role moves to a window and back with its sign-in and its tab', { skip, timeout: 110_000 }, async () => {
  const { browser, running, ask, end } = await start({ doneMs: 3000 });
  const state = async () => (await ask('GET', `/oma/window?userId=${user}`)).body.state;
  try {
    const mine = await tab(ask, user), theirs = await tab(ask, other);
    await evaluate(ask, user, mine, signIn('two'));
    const began = Date.now();
    await browser.openWindow(user);
    const seconds = (Date.now() - began) / 1000;
    console.log(`the window was there after ${seconds.toFixed(1)} s`);
    assert.ok(seconds < 20, 'no part of the browser is waited for in vain');
    assert.deepEqual(browser.status().windows, [{ identity: user, state: 'open' }]);
    const shown = windowed(await running());
    assert.ok(shown.length > 0 && shown.every(({ command }) => !command.includes('-headless')), 'a browser with windows runs');
    if (process.platform === 'darwin') {
      const [pid] = shown.filter(({ command }) => /MacOS\/camoufox /.test(command)).map((part) => part.pid);
      assert.match(execFileSync('/usr/bin/lsappinfo', ['info', '-only', 'name', '-app', `#${pid}`], { encoding: 'utf8' }), /"OMA Browser"/, 'what the Dock says');
    }
    assert.equal(await evaluate(ask, user, mine, signedIn), 'session=two|two', 'the same tab id, now in the window');
    assert.equal(await evaluate(ask, other, theirs, 'document.title'), 'Example Domain', 'other roles go on in the background');
    // The person signs in to something else in the window, and says it is done.
    await evaluate(ask, user, mine, signIn('three'));
    await ask('POST', '/oma/window', { userId: user, open: false });
    await until('the end of the person\'s part', async () => await state() === 'done');
    assert.equal(await evaluate(ask, user, mine, signedIn), 'session=three|three', 'the agent goes on in the page as the person left it');
    await until('the way back', async () => await state() === 'closed');
    assert.equal(await evaluate(ask, user, mine, signedIn), 'session=three|three', 'the same tab id, in the background again');
    await until('the end of the window browser', async () => !windowed(await running()).length);
    assert.equal((await ask('GET', `/tabs?userId=${user}`)).body.tabs[0].tabId, mine);
  } finally { await end(); }
});

test('what was typed in a form is there in the window, and back again', { skip, timeout: 110_000 }, async () => {
  const { browser, folder, servers, ask, end } = await start();
  // tests/live/late-form.html: it replaces the first field, draws one late, and empties one after two seconds.
  const seen = `['#top input', '[name=about]', '[name=late]', '#second', '[hidden] input'].map((at) => document.querySelector(at)?.value ?? '-').join('|')`;
  const type = (page, text) => evaluate(ask, user, page, `['#top input', '[name=about]', '[name=late]'].forEach((at, i) => { document.querySelector(at).value = '${text} ' + i; })`);
  const ready = (page) => until('the last change of the page', () => evaluate(ask, user, page, `document.title === 'Ready'`));
  const has = async (page, text) => { await ready(page); assert.equal(await evaluate(ask, user, page, seen), `${text} 0|${text} 1|${text} 2||`); };
  try {
    const mine = await tab(ask, user, form);
    await ready(mine);
    await type(mine, 'a made-up title');
    await browser.openWindow(user);
    await has(mine, 'a made-up title');
    await type(mine, 'a better title');
    await browser.closeWindow(user);
    await has(mine, 'a better title');
    // Now with six newer pages, and a person who quits the browser with Cmd+Q or a crash in place of pressing Done.
    for (let more = 0; more < 6; more++) await tab(ask, user);
    await browser.openWindow(user);
    await has(mine, 'a better title');
    await type(mine, 'the last title');
    await pause(4000);
    await quit(servers.at(-1));
    await until('noticing it', () => browser.status().windows.length === 0);
    await has(mine, 'the last title');
    assert.equal((await ask('GET', `/tabs?userId=${user}`)).body.tabs.length, 7);
    assert.ok(!readdirSync(join(folder, 'camofox')).filter((name) => name.endsWith('.log')).some((name) => /a made-up title|a better title/.test(readFileSync(join(folder, 'camofox', name), 'utf8'))), 'what is typed is in no log');
  } finally { await end(); }
});

test('a person closes the window of one page, and then of all', { skip, timeout: 110_000 }, async () => {
  const { browser, ask, end } = await start();
  const typed = `document.querySelector('#second').value`, list = async () => (await ask('GET', `/tabs?userId=${user}`)).body.tabs.map(({ tabId }) => tabId).sort();
  // Camofox's scripts have the browser's rights, so this closes the window as its red button does.
  const shut = (page) => evaluate(ask, user, page, `setTimeout(() => window.close(), 50)`);
  try {
    const mine = await tab(ask, user, form), second = await tab(ask, user), both = [mine, second].sort();
    await evaluate(ask, user, mine, `${typed} = 'my words'`);
    await browser.openWindow(user);
    await pause(2500);
    await shut(mine);
    await pause(500);
    assert.deepEqual(await list(), both);
    assert.equal(browser.status().windows[0].state, 'open', 'the other window stays');
    await browser.openWindow(user); // Show the window
    assert.equal(await evaluate(ask, user, mine, typed), 'my words');
    // The agent opens one more while the window is there, and the person closes only that.
    const late = await tab(ask, user), all = [...both, late].sort();
    await pause(2500);
    await shut(late);
    await pause(500);
    assert.deepEqual(await list(), all);
    assert.equal(await evaluate(ask, user, late, 'document.domain'), 'example.com', 'it opens again for the agent');
    // And one more, which the agent closes after the person has closed its window.
    const gone = await tab(ask, user);
    await pause(2500);
    await shut(gone);
    await pause(500);
    assert.equal((await list()).length, 4);
    assert.equal((await ask('DELETE', `/tabs/${gone}?userId=${user}`)).status, 200);
    assert.deepEqual(await list(), all);
    await shut(mine); await shut(second); await shut(late);
    await pause(300);
    assert.deepEqual(await list(), all, 'Approvals looks before anybody has noticed');
    assert.equal(await evaluate(ask, user, mine, typed), 'my words');
    assert.equal(await evaluate(ask, user, late, 'document.domain'), 'example.com');
    assert.deepEqual(browser.status().windows, []);
  } finally { await end(); }
});

test('a person who quits the browser instead of closing the window keeps the sign-in', { skip, timeout: 90_000 }, async () => {
  const { browser, folder, servers, ask, end } = await start();
  try {
    await browser.openWindow(user, { url: site });
    const { tabId } = (await ask('GET', `/tabs?userId=${user}`)).body.tabs[0];
    await evaluate(ask, user, tabId, signIn('four'));
    const saved = () => readdirSync(join(folder, 'camofox/profiles'), { recursive: true }).filter((name) => name.endsWith('.json'))
      .some((name) => readFileSync(join(folder, 'camofox/profiles', name), 'utf8').includes('four'));
    await until('saving while the window is open', saved, 8000);
    await quit(servers.at(-1));
    await until('noticing it', () => browser.status().windows.length === 0);
    const [open] = (await ask('GET', `/tabs?userId=${user}`)).body.tabs;
    assert.equal(await evaluate(ask, user, open.tabId, signedIn), 'session=four|four');
  } finally { await end(); }
});

test('a window that shows one site loses no sign-in of another, when the person quits the browser', { skip, timeout: 110_000 }, async () => {
  const { browser, folder, key, servers, ask, end } = await start();
  const profile = () => readdirSync(join(folder, 'camofox/profiles'), { recursive: true }).filter((name) => name.endsWith('storage-state.json'))
    .map((name) => readFileSync(join(folder, 'camofox/profiles', name), 'utf8')).join('');
  try {
    const first = await tab(ask, user), second = await tab(ask, user, form);
    await evaluate(ask, user, first, signIn('seven'));
    await evaluate(ask, user, second, `localStorage.setItem('old', 'signed-in-before')`);
    await ask('DELETE', `/tabs/${first}?userId=${user}`);
    await browser.openWindow(user);
    assert.equal((await ask('GET', `/tabs?userId=${user}`)).body.tabs.length, 1, 'the window shows only the second site');
    await evaluate(ask, user, second, `localStorage.clear(); document.cookie = 'here=seven; max-age=86400'`);
    await until('saving while the window is open', () => profile().includes('"here"') && !profile().includes('signed-in-before'));
    await quit(servers.at(-1));
    await until('noticing it', () => browser.status().windows.length === 0);
    await browser.stop();
    const again = asker((await browser.start()).port, key);
    assert.equal(await evaluate(again, user, await tab(again, user), signedIn), 'session=seven|seven');
    assert.equal(await evaluate(again, user, await tab(again, user, form), 'document.cookie + localStorage.length'), 'here=seven0', 'and who signed out there stays signed out');
  } finally { await end(); }
});

test('a window that opens while the background still stops and saves has the latest sign-in', { skip, timeout: 110_000 }, async () => {
  const { ensure } = CamofoxServer.prototype;
  let background;
  CamofoxServer.prototype.ensure = function () { background ??= this; return ensure.call(this); };
  const { browser, servers, ask, end } = await start();
  try {
    await evaluate(ask, user, await tab(ask, user), signIn('eight'));
    const [saves] = servers, resume = setTimeout(() => saves.kill('SIGCONT'), 7000);
    saves.kill('SIGSTOP'); // a busy computer: it saves a few seconds later
    const stopping = background.stop();
    await browser.openWindow(user, { url: site });
    const { tabId } = (await ask('GET', `/tabs?userId=${user}`)).body.tabs[0];
    assert.equal(await evaluate(ask, user, tabId, signedIn), 'session=eight|eight');
    await browser.closeWindow(user);
    await stopping; clearTimeout(resume);
    assert.equal(await evaluate(ask, user, await tab(ask, user), signedIn), 'session=eight|eight');
  } finally {
    CamofoxServer.prototype.ensure = ensure;
    servers[0].kill('SIGCONT');
    await end();
  }
});

test('after a crash of the window server its role comes back only when the old browser is gone', { skip, timeout: 110_000 }, async () => {
  const { browser, folder, servers, ask, end } = await start();
  const opened = () => readFileSync(join(folder, 'camofox/camofox-background.log'), 'utf8').split('\n').filter((line) => line.includes('"session created"') && line.includes(user)).map((line) => Date.parse(JSON.parse(line).ts));
  try {
    const page = await tab(ask, user);
    await tab(ask, other); // so the background server is awake, and could have the role again at once
    await evaluate(ask, user, page, signIn('nine'));
    await browser.openWindow(user);
    await pause(2500);
    const server = servers.at(-1), parts = familyOf(server, await processes()), main = parts.filter(({ parent }) => parent === server.pid);
    assert.deepEqual(main.map(({ program }) => program), [platform().executable(realpathSync(browserFolder))], 'by this name it counts also when nobody noted it');
    assert.equal(await signal(main, 'SIGSTOP', { processes }), 1); // it hangs, so it doesn't notice that its server is gone
    assert.ok(server.kill('SIGKILL'));
    let ran, found;
    const ends = (async () => { for (let now = Date.now(); stillRunning(main, await processes()).length; now = Date.now()) { ran = now; await pause(50); } })();
    await until('an answer', async () => { found = await evaluate(ask, user, page, signedIn).catch(() => undefined); return found; }); // an agent tries again after a 503
    assert.equal(found, 'session=nine|nine');
    await ends;
    assert.equal(opened().length, 2);
    assert.ok(opened()[1] > ran, `the role was open again ${ran - opened()[1]} ms before the old browser was gone`);
    await until('the end of its parts', async () => !stillRunning(parts, await processes()).length);
  } finally { await end(); }
});

test('a sign-in of the last second before the app quits is saved, also while another page is slow', { skip, timeout: 110_000 }, async () => {
  const { browser, folder, key, ask, end } = await start(), profiles = join(folder, 'camofox/profiles');
  const saved = () => Math.max(...readdirSync(profiles, { recursive: true }).filter((name) => name.endsWith('storage-state.json')).map((name) => statSync(join(profiles, name)).mtimeMs));
  try {
    const first = await tab(ask, user), slow = await tab(ask, user, form);
    await evaluate(ask, user, first, signIn('early'));
    await browser.openWindow(user);
    // Something is new at each look, and a look at the other page takes as long as anybody waits for one.
    await evaluate(ask, user, first, `setInterval(() => localStorage.setItem('now', Date.now()), 50); 1`);
    await evaluate(ask, user, slow, `setTimeout(() => { for (const end = Date.now() + 6500; Date.now() < end;); }, 0); 1`);
    await pause(300);
    for (const before = saved(); saved() === before;) await pause(10);
    await pause(1150); // the next look has read the first page, and waits for the other one
    await evaluate(ask, user, first, signIn('late'));
    await browser.stop();
    const again = asker((await browser.start()).port, key);
    assert.equal(await evaluate(again, user, await tab(again, user), signedIn), 'session=late|late');
  } finally { await end(); }
});

test('a stop while the browser still starts leaves nothing behind', { skip, timeout: 60_000 }, async () => {
  const { servers, running, ask, end } = await start(), asked = tab(ask, user).catch(() => undefined);
  await until('the start', async () => servers.length > 0 && (await running()).length > 1);
  await end();
  assert.equal(await asked, undefined);
  await pause(1500);
  assert.deepEqual([servers.length, await running()], [1, []]);
});

test('closes the browser when nobody uses it, then the server, and starts again', { skip, timeout: 90_000 }, async () => {
  const { browser, running, ask, end } = await start({ tabMs: 60_000, sessionMs: 2000, browserMs: 1000, serverMs: 4000 });
  try {
    await evaluate(ask, user, await tab(ask, user), signIn('five'));
    await until('the idle stop', () => browser.status().state === 'idle', 80_000);
    assert.deepEqual(await running(), []);
    assert.equal(await evaluate(ask, user, await tab(ask, user), signedIn), 'session=five|five');
  } finally { await end(); }
});
