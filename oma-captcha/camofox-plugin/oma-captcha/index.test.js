import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock, test } from 'node:test';
import vm from 'node:vm';

import { frameSpec, isChallengeMedia, onShow, probeFrame, register, resolveFrame, validateMouseSteps } from './index.js';

const require = createRequire(import.meta.url);
const { enable } = require('./enable.cjs');
const here = new URL('.', import.meta.url).pathname;

// The image's own config (camofox-browser 1.6.0): a per-plugin object.
const imageConfig = { id: 'camofox-browser', version: '1.6.0', interactive: { mode: 'off' },
  plugins: { youtube: { enabled: true }, persistence: { enabled: true }, vnc: { enabled: false, resolution: '1920x1080' } } };

test("the preload adds the plugin to the image's list and leaves the rest alone", () => {
  const dir = mkdtempSync(join(tmpdir(), 'camofox-config-'));
  const file = join(dir, 'camofox.config.json');
  writeFileSync(file, JSON.stringify(imageConfig));
  assert.equal(enable(file), true);
  assert.equal(enable(file), false);                                   // twice: nothing more to do
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf-8')), { ...imageConfig,
    plugins: { ...imageConfig.plugins, 'oma-captcha': { enabled: true } } });

  writeFileSync(file, JSON.stringify({ plugins: ['youtube'] }));
  enable(file);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf-8')).plugins, ['youtube', 'oma-captcha']);
  writeFileSync(file, JSON.stringify({ id: 'no list' }));             // no list: every folder loads already
  assert.equal(enable(file), false);
  assert.equal(enable(join(dir, 'missing.json')), false);
});

test('preloaded into a node process, it runs only when switched on', () => {
  const dir = mkdtempSync(join(tmpdir(), 'camofox-config-'));
  const file = join(dir, 'camofox.config.json');
  writeFileSync(file, JSON.stringify(imageConfig));
  const run = (flag) => execFileSync(process.execPath, ['-e', ''], { env: { ...process.env, OMA_CAPTCHA_CAMOFOX_CONFIG: file,
    NODE_OPTIONS: `--require ${join(here, 'enable.cjs')}`, OMA_CAPTCHA_PLUGIN: flag } });
  run('0');
  assert.equal(JSON.parse(readFileSync(file, 'utf-8')).plugins['oma-captcha'], undefined);
  run('1');
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf-8')).plugins['oma-captcha'], { enabled: true });
});

test('challenge media is only audio and images from challenge hosts', () => {
  assert.equal(isChallengeMedia('https://www.google.com/recaptcha/api2/payload/audio.mp3?p=x', 'audio/mp3'), true);
  assert.equal(isChallengeMedia('https://imgs3.hcaptcha.com/tip/abc', 'image/jpeg'), true);
  assert.equal(isChallengeMedia('https://static.geetest.com/pictures/bg.png', ''), true);
  assert.equal(isChallengeMedia('https://example.com/logo.png', 'image/png'), false);
  assert.equal(isChallengeMedia('https://www.google.com/recaptcha/api.js', 'text/javascript'), false);
});

test('mouse steps are checked and bounded', () => {
  // One movement each: Camoufox draws a hand-like path for every step it is given, so splitting one up only slows it.
  assert.deepEqual(validateMouseSteps([{ type: 'move', x: 1, y: 2, steps: 500 }, { type: 'down' }, { type: 'wait', ms: 900 }, { type: 'up' }])[0],
    { type: 'move', x: 1, y: 2 });
  assert.throws(() => validateMouseSteps([]), /non-empty/);
  assert.throws(() => validateMouseSteps([{ type: 'scroll' }]), /type must be/);
  assert.throws(() => validateMouseSteps([{ type: 'click', x: 'a', y: 1 }]), /finite/);
  assert.throws(() => validateMouseSteps([{ type: 'wait', ms: 20000 }, { type: 'wait', ms: 20000 }]), /more than/);
});

test('a press lands only inside the visible page', () => {
  const view = { width: 1280, height: 720 };
  assert.equal(onShow({ x: 100, y: 300, width: 300, height: 65 }, view), true);
  assert.equal(onShow({ x: 100, y: 1840, width: 300, height: 65 }, view), false);       // below the fold, as on most long forms
  assert.equal(onShow({ x: 100, y: 690, width: 300, height: 65 }, view), false);        // cut by the bottom edge
  assert.equal(onShow({ x: 0, y: -40, width: 1280, height: 900 }, view), true);         // too tall to fit: its middle counts
});

function fakePage() {
  const main = { url: () => 'https://example.com/', name: () => '', isDetached: () => false, parentFrame: () => null };
  const child = { url: () => 'https://www.google.com/recaptcha/api2/bframe?k=x', name: () => 'c-abc', isDetached: () => false, parentFrame: () => main };
  return { frames: () => [main, child], mainFrame: () => main, main, child, viewportSize: () => ({ width: 1280, height: 720 }) };
}

/** A framed tick box far down a page that scrolls to it. `over` lies on top of the frame until `closedBy` (a key, or 'button'). */
function longPage(over = '', closedBy = '') {
  const page = fakePage();
  let y = 2400;
  const scrolled = [], calls = [];
  const boxAt = (dy, width, height) => async () => ({ x: 200, y: y + dy, width, height });
  const element = (name, box) => ({ boundingBox: box, evaluate: async (fn, at) => {
    if (at) return over;                                              // coverOf asks with a point, the scroll without one
    scrolled.push(name);
    y = 330;
    return undefined;
  } });
  const tick = element('tick', boxAt(20, 28, 28));
  page.child.frameElement = async () => element('frame', boxAt(0, 304, 78));
  page.child.locator = () => ({ nth: () => ({ elementHandle: async () => tick }) });
  const button = { click: async () => { calls.push(['close button']); over = ''; } };
  page.main.evaluateHandle = async () => ({ asElement: () => (closedBy === 'button' ? button : null) });
  return Object.assign(page, { scrolled, calls, url: () => 'https://example.com/', isClosed: () => false, on: () => {},
    waitForTimeout: async () => {}, close: async () => calls.push(['page closed']),
    keyboard: { press: async (key) => { calls.push(['key', key]); if (key === closedBy) over = ''; } },
    mouse: { move: async (...a) => calls.push(['move', ...a]), click: async (...a) => calls.push(['click', ...a]),
      down: async () => calls.push(['down']), up: async () => calls.push(['up']) } });
}

async function served(page) {
  const routes = {};
  const app = { get: (path, _auth, handler) => { routes[path] = handler; }, post: (path, _auth, handler) => { routes[path] = handler; } };
  const sessions = new Map([['oma-demo', { tabGroups: new Map([['g', new Map([['t1', { page }]])]]) }]]);
  await register(app, { sessions, normalizeUserId: (u) => u, log: () => {} });
  return async (name, body) => {
    const reply = { status: 200 };
    const res = { status(code) { reply.status = code; return this; }, json(answer) { reply.body = answer; } };
    await routes[`/tabs/:tabId/captcha/${name}`]({ params: { tabId: 't1' }, body: { userId: 'oma-demo', ...body } }, res);
    return reply;
  };
}

test('a box below the visible page is scrolled to before it is pressed', async () => {
  const page = longPage();
  const ask = await served(page);
  const reply = await ask('click', { frame: 1, selector: '#recaptcha-anchor' });
  assert.equal(reply.body.moved, true);
  assert.deepEqual(page.scrolled, ['frame', 'tick']);                 // the page to the frame, then the frame to the box
  const [, x, y] = page.calls.at(-1);
  assert.ok(x > 200 && x < 228 && y > 350 && y < 378, `pressed at ${x},${y}`);

  const again = await ask('reveal', { frame: 1 });
  assert.equal(again.body.moved, false);                              // in view now: the page stays still
});

test('a press that could not land is an error, never a silent miss', async () => {
  const page = longPage('div#cookie-bar');
  const ask = await served(page);
  const covered = await ask('click', { frame: 1, selector: '#recaptcha-anchor' });
  assert.deepEqual([covered.status, covered.body.error], [409, 'div#cookie-bar covers #recaptcha-anchor']);
  assert.equal((await ask('reveal', { frame: 1 })).body.error, 'div#cookie-bar covers the check');
  const outside = await ask('mouse', { steps: [{ type: 'move', x: 230, y: 2430 }, { type: 'click', x: 230, y: 2430 }] });
  assert.equal(outside.status, 409);
  assert.match(outside.body.error, /outside the visible page/);
  assert.equal((await ask('mouse', { steps: [{ type: 'move', x: 230, y: 2430 }, { type: 'down' }] })).status, 409);
  assert.deepEqual(page.calls.filter(([name]) => name !== 'key'), []);
});

test('a dialog over the check is closed before the check is pressed', async () => {
  // Future Tools, 29 December: its newsletter dialog lies over the form, and every press on the box went to the dialog.
  for (const [closedBy, calls] of [['Escape', ['key', 'move', 'click']], ['button', ['key', 'close button', 'move', 'click']]]) {
    const page = longPage('div.absolute', closedBy);
    const reply = await (await served(page))('click', { frame: 1, selector: '#recaptcha-anchor' });
    assert.equal(reply.status, 200, closedBy);
    assert.deepEqual(page.calls.map(([name]) => name), calls);
  }
});

test('a page whose mouse gets stuck is closed, so the other tabs can go on', async () => {
  const page = longPage();
  page.mouse.move = () => new Promise(() => {});                      // the browser never answers this movement
  const ask = await served(page);
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const waiting = ask('mouse', { steps: [{ type: 'move', x: 230, y: 330 }, { type: 'click', x: 230, y: 330 }] });
    await new Promise((done) => { setImmediate(done); });
    mock.timers.tick(35000);
    const reply = await waiting;
    assert.equal(reply.status, 410);                                  // the solver reads it as a closed page: no refusal
    assert.deepEqual(page.calls, [['page closed']]);
  } finally {
    mock.timers.reset();
  }
});

test('a puzzle frame that waits hidden on the page is not an open puzzle', async () => {
  // Betabound's form, 29 December: its hidden reCAPTCHA puzzle had a full-size box at the top of the page.
  const page = longPage();
  const facts = { url: 'https://www.google.com/recaptcha/enterprise/bframe', recaptcha: { image: true } };
  page.main.evaluate = async () => ({ url: 'https://example.com/' });
  page.child.evaluate = async () => facts;
  for (const seen of [false, true]) {
    page.child.frameElement = async () => ({ isVisible: async () => seen, boundingBox: async () => ({ x: 1, y: 1, width: 1918, height: 150 }) });
    const { body } = await (await served(page))('scan', {});
    assert.equal(body.frames[1].box === null, !seen);
  }
});

test('frames are picked by index, address or name', () => {
  const page = fakePage();
  assert.equal(resolveFrame(page, frameSpec({})), page.main);
  assert.equal(resolveFrame(page, frameSpec({ frame: 1 })), page.child);
  assert.equal(resolveFrame(page, frameSpec({ frame: { urlIncludes: '/bframe' } })), page.child);
  assert.equal(resolveFrame(page, frameSpec({ frame: { name: 'c-abc' } })), page.child);
  assert.throws(() => resolveFrame(page, frameSpec({ frame: 5 })), /frame not found/);
  assert.throws(() => frameSpec({ frame: 'side' }), /frame must be/);
});

/** What the probe finds on a page of these elements, given in their order: tag, attributes, and place on screen. */
function probed(...elements) {
  const made = elements.map(([tag, attributes, [x, y, width, height]], order) => ({
    order, tagName: tag.toUpperCase(), id: attributes.id || '', className: attributes.class || '', innerText: '',
    getAttribute: (name) => attributes[name] ?? null,
    getBoundingClientRect: () => ({ x, y, width, height }),
    compareDocumentPosition: (other) => (other.order > order ? 4 : 2),
  }));
  const fits = (el, part) => part === el.tagName.toLowerCase() || (part.startsWith('.') && el.className.split(' ').includes(part.slice(1)))
    || (el.tagName === 'INPUT' && part === `input[type=${el.getAttribute('type')}]`);
  const all = (selector) => made.filter((el) => selector.split(', ').some((part) => fits(el, part)));
  const page = { document: { querySelectorAll: all, querySelector: (selector) => all(selector)[0] ?? null, body: { innerText: '' }, title: '' },
    addEventListener() {}, getComputedStyle: () => ({ visibility: 'visible', display: 'block', opacity: '1', backgroundImage: 'none' }),
    location: { href: 'https://toolhub.example/register' }, innerWidth: 1280, innerHeight: 900, Node: { DOCUMENT_POSITION_FOLLOWING: 4 } };
  const { images, inputs } = vm.runInNewContext(`(${probeFrame})()`, Object.assign(page, { window: page }));
  return { pictures: Array.from(images, ({ box }) => box.y), fields: Array.from(inputs, ({ name }) => name) };
}

test('a picture code is found whatever its field is called, and when its letters are drawn with text', () => {
  const text = (name, y) => ['input', { type: 'text', name }, [100, y, 300, 34]];
  // trendystartups.com: the field is "varchr", and the one above the picture is nearly as close.
  assert.deepEqual(probed(text('company', 140), ['img', { src: '/img/CaptchaSecurityImages.php' }, [100, 200, 150, 50]], text('varchr', 270), text('city', 320)),
    { pictures: [200], fields: ['varchr'] });
  // appysmarts.com: jQuery Real Person draws the letters with characters, beside a field named after the check.
  assert.deepEqual(probed(text('comments', 140), text('captcha', 200), ['div', { class: 'realperson-text' }, [420, 200, 130, 28]]),
    { pictures: [200], fields: ['captcha'] });
  // A badge is no check: a form beside it isn't taken for one.
  assert.deepEqual(probed(['img', { alt: 'Verified Tools' }, [100, 100, 120, 40]], text('email', 160)).fields, []);
});

test('the probe is self-contained so it can run in any frame', () => {
  const source = probeFrame.toString();
  assert.doesNotMatch(source, /\bimport\b|\brequire\(/);
  assert.doesNotThrow(() => new Function(`return (${source})`));
});

test('routes register behind the API key and find tabs in the session', async () => {
  const routes = {};
  const app = { get: (path, auth, handler) => { routes[`GET ${path}`] = { auth, handler }; },
    post: (path, auth, handler) => { routes[`POST ${path}`] = { auth, handler }; } };
  const guard = () => 'guard';
  const page = { ...fakePage(), isClosed: () => false, mouse: { calls: [], move: async (...a) => page.mouse.calls.push(['move', ...a]),
    down: async () => page.mouse.calls.push(['down']), up: async () => page.mouse.calls.push(['up']),
    click: async (...a) => page.mouse.calls.push(['click', ...a]) }, waitForTimeout: async () => {} };
  const tab = { page, toolCalls: 0 };
  const sessions = new Map([['oma-demo', { tabGroups: new Map([['g', new Map([['t1', tab]])]]) }]]);
  await register(app, { sessions, normalizeUserId: (u) => u, log: () => {}, auth: () => guard });
  assert.equal(routes['POST /tabs/:tabId/captcha/mouse'].auth, guard);
  for (const name of ['scan', 'media']) assert.ok(routes[`GET /tabs/:tabId/captcha/${name}`]);
  for (const name of ['eval', 'locate', 'click', 'mouse', 'shot', 'fetch', 'handover/look']) assert.ok(routes[`POST /tabs/:tabId/captcha/${name}`]);

  const reply = {};
  const res = { status(code) { reply.status = code; return this; }, json(body) { reply.body = body; } };
  await routes['POST /tabs/:tabId/captcha/mouse'].handler(
    { params: { tabId: 't1' }, body: { userId: 'oma-demo', steps: [{ type: 'move', x: 5, y: 6 }, { type: 'down' }, { type: 'up' }] } }, res);
  assert.deepEqual(reply.body, { ok: true, steps: 3 });
  assert.deepEqual(page.mouse.calls.map((c) => c[0]), ['move', 'down', 'up']);
  assert.equal(tab.toolCalls, 1);

  await routes['POST /tabs/:tabId/captcha/mouse'].handler({ params: { tabId: 'nope' }, body: { userId: 'oma-demo', steps: [{ type: 'down' }] } }, res);
  assert.equal(reply.status, 404);
});
