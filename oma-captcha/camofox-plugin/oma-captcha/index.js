/**
 * OMA CAPTCHA plugin for Camofox.
 *
 * The core API evaluates scripts in a tab's main page only and screenshots the whole viewport, but CAPTCHA
 * widgets (reCAPTCHA, hCaptcha, Turnstile, Arkose, DataDome...) live in cross-origin frames. This plugin gives
 * OMA's solver (oma-captcha) what it needs inside them, on the same browser session the agent drives:
 *
 *   GET  /tabs/:tabId/captcha/scan     every frame with its viewport box and the challenge facts found in it
 *   POST /tabs/:tabId/captcha/eval     evaluate an expression inside one frame
 *   POST /tabs/:tabId/captcha/locate   elements matching a selector inside one frame, with viewport boxes
 *   POST /tabs/:tabId/captcha/click    a trusted, humanized click on an element inside one frame
 *   POST /tabs/:tabId/captcha/mouse    a trusted mouse sequence (move, down, up, click, wait): drags, press-and-hold
 *   POST /tabs/:tabId/captcha/shot     a PNG of one frame, one element or a viewport rectangle
 *   POST /tabs/:tabId/captcha/fetch    download a URL from inside a frame (its origin and cookies), e.g. challenge audio
 *   GET  /tabs/:tabId/captcha/media    challenge audio and images the page loaded since the first scan
 *
 * A check that refuses this browser is ticked by the owner in their own (handover.js):
 *
 *   POST /tabs/:tabId/captcha/handover          get the page ready for the owner's code, its fields kept
 *   POST /tabs/:tabId/captcha/handover/restore  open such a page again, filled in as it was
 *   POST /tabs/:tabId/captcha/handover/finish   give the page the code, and press its own button
 *   POST /tabs/:tabId/captcha/handover/look     on which pages of its site a check can be ticked by whoever opens this tab
 *
 * Enabled by OMA_CAPTCHA_PLUGIN=1 (plugin.json). Every route sits behind Camofox's own API key.
 */

import { createHandovers } from './handover.js';

const MAX_FRAMES = 40;
const PROBE_TIMEOUT_MS = 2500;
const MEDIA_KEEP = 16;
const MEDIA_MAX_BYTES = 4 * 1024 * 1024;
const FETCH_MAX_BYTES = 8 * 1024 * 1024;
const MOUSE_MAX_MS = 30000;
const MOUSE_MAX_STEPS = 400;
const MOUSE_STUCK_MS = 35000;       // longer than Camofox's own 30 s for an action, so its stuck page is freed first

// Hosts that serve challenge media (audio clips, puzzle images). Anything else a page loads is never kept.
const CHALLENGE_MEDIA = /(google\.com|recaptcha\.net|gstatic\.com)\/recaptcha|hcaptcha\.com|imgs\d*\.hcaptcha|challenges\.cloudflare\.com|arkoselabs\.com|funcaptcha\.com|geetest\.com|captcha-delivery\.com|awswaf|smartcaptcha|mtcaptcha\.com|captcha\.qq\.com|captcha\.qcloud\.com|px-cdn\.net|perimeterx|friendlycaptcha|captcha/i;
const MEDIA_TYPE = /^(audio|image)\//i;
const MEDIA_EXT = /\.(mp3|wav|ogg|m4a|png|jpe?g|webp|gif)(\?|#|$)/i;

export function isChallengeMedia(url, contentType) {
  if (typeof url !== 'string' || !CHALLENGE_MEDIA.test(url)) return false;
  return MEDIA_TYPE.test(contentType || '') || MEDIA_EXT.test(url);
}

/**
 * Runs inside every frame. Returns raw facts only; oma-captcha classifies them, so a new challenge kind needs no
 * plugin change unless it needs a new fact. Must stay self-contained (it is serialized into the page).
 */
export function probeFrame() {
  const doc = document;
  const visible = (el) => {
    if (!el || !el.getBoundingClientRect) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const s = getComputedStyle(el);
    return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity || 1) > 0.05;
  };
  const box = (el) => {
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
  };
  const one = (sel) => { try { return doc.querySelector(sel); } catch { return null; } };
  const all = (sel) => { try { return Array.from(doc.querySelectorAll(sel)); } catch { return []; } };
  const text = (el, max = 300) => (el ? (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, max) : '');
  const attrs = (el) => [el.id, el.className && String(el.className), el.getAttribute('name'), el.getAttribute('alt'),
    el.getAttribute('src'), el.getAttribute('placeholder'), el.getAttribute('aria-label'), el.getAttribute('title')]
    .filter(Boolean).join(' ').slice(0, 600);
  const bgUrl = (el) => {
    if (!el) return '';
    const m = /url\(["']?([^"')]+)["']?\)/.exec(getComputedStyle(el).backgroundImage || '');
    return m ? m[1] : '';
  };

  const tokens = {};
  for (const name of ['g-recaptcha-response', 'h-captcha-response', 'cf-turnstile-response', 'frc-captcha-solution',
    'frc-captcha-response', 'altcha', 'cap-token', 'mtcaptcha-verifiedtoken', 'procaptcha-response',
    'smart-token', 'captcha_token', 'aws-waf-token', 'geetest_validate', 'pass_token']) {
    const els = all(`[name="${name}"]`);
    if (els.length) tokens[name] = Math.max(...els.map((el) => String(el.value || '').length));
  }
  // Turnstile inside a closed shadow root (Cloudflare's own challenge page, newer embeds): its frame reports no
  // address or position, but the element hosting it, around its response field, has the widget's box.
  const turnstileHosts = all('input[name="cf-turnstile-response"]').map((input) => {
    let el = input.parentElement;
    for (let depth = 0; el && depth < 6; depth += 1, el = el.parentElement) {
      const r = el.getBoundingClientRect();
      if (r.width >= 120 && r.height >= 40 && r.height <= 160 && visible(el)) return box(el);
    }
    return null;
  }).filter(Boolean).slice(0, 3);

  // Cloudflare's widget tells its page how it goes: drawn anew, a box to tick, passed, a pass that ran out, or a refusal
  // with its code ("600010"). Listen from the first look on, and keep them in order.
  if (!window.omaTurnstileSaid) {
    window.omaTurnstileSaid = [];
    window.addEventListener('message', ({ data, origin }) => {
      if (!data || data.source !== 'cloudflare-challenge' || !/\.cloudflare\.com$/.test(origin)) return;
      const word = { init: 'new', interactiveBegin: 'box', complete: 'passed', tokenExpired: 'expired',
        fail: String(data.code).slice(0, 12) }[data.event];
      if (word) window.omaTurnstileSaid.push(word);
    });
  }

  const widgetSelectors = {
    recaptcha: '.g-recaptcha, [data-sitekey].g-recaptcha, #g-recaptcha',
    hcaptcha: '.h-captcha, [data-hcaptcha-widget-id]',
    turnstile: '.cf-turnstile, [data-turnstile-sitekey]',
    friendly: '.frc-captcha',
    altcha: 'altcha-widget',
    cap: 'cap-widget',
    perimeterx: '#px-captcha',
    awswaf: 'awswaf-captcha, #captcha-container',
    geetest: '.geetest_box, .geetest_panel, .geetest_holder, .geetest_widget, .geetest_captcha',
    mtcaptcha: '.mtcaptcha, #mtcaptcha',
    lemin: '#lemin-cropped-captcha, [id^="lemin"]',
    yandex: '.smart-captcha, [data-smartcaptcha]',
    procaptcha: '.procaptcha, [data-procaptcha]',
  };
  const widgets = [];
  for (const [kind, sel] of Object.entries(widgetSelectors)) {
    for (const el of all(sel).slice(0, 4)) {
      widgets.push({ kind, visible: visible(el), box: box(el), sitekey: el.getAttribute('data-sitekey') || '',
        size: el.getAttribute('data-size') || '', text: text(el, 160) });
    }
  }

  // Pictures may be <img>, <canvas>, a box drawing it as a background (MTCaptcha's labelled div) or letters drawn with text
  // characters (jQuery Real Person).
  const pictures = all('img, canvas, [role="img"], [aria-label*="captcha" i], [class*="captcha" i][style*="background"], .mtcap-image, .realperson-text').filter((el) => {
    if (!visible(el)) return false;
    const r = el.getBoundingClientRect();
    return r.width >= 40 && r.width <= 500 && r.height >= 15 && r.height <= 300
      && /captcha|mtcap|verif|security.?code|kaptcha|checkcode|validat|imgcode|vcode|seccode|realperson/i.test(attrs(el));
  }).slice(0, 6);
  const images = pictures.map((el) => ({ tag: el.tagName.toLowerCase(), box: box(el), hint: attrs(el).slice(0, 200) }));

  const fields = all('input:not([type]), input[type=text], input[type=tel], input[type=number], input[type=search]').filter(visible);
  const named = fields.filter((el) => /captcha|mtcap|code|verif|security|answer|characters|kaptcha|vcode|solution/i.test(attrs(el)));
  // Some sites call the answer's field anything ("varchr"). Beside a picture that says it is a CAPTCHA, and with no field named
  // after it, that is the next field on the page. A badge ("Verified") is no such picture: its next field is the form's own.
  const captcha = pictures.find((el) => /captcha|realperson/i.test(attrs(el)));
  const next = captcha && fields.find((el) => captcha.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
  const inputs = (named.length ? named : [next].filter(Boolean))
    .slice(0, 6).map((el) => ({ box: box(el), hint: attrs(el).slice(0, 200), name: el.getAttribute('name') || '',
      id: el.id || '' }));

  const body = text(doc.body, 4000).toLowerCase();
  const phrases = ['select all images', 'select all squares', 'click verify once', 'press and hold', 'press & hold',
    'slide to', 'drag the', 'slide the', 'verify you are human', "i'm not a robot", 'i am human', 'checking your browser',
    'just a moment', 'please click', 'please select', 'type the characters', 'enter the characters', 'complete the puzzle',
    'rotate the', 'pick the', 'use the arrows', 'solve this puzzle', 'are you a robot', 'security check', 'human verification',
  ].filter((p) => body.includes(p));

  const anchor = one('#recaptcha-anchor');
  // reCAPTCHA marks its panels by id (#rc-imageselect, #rc-audio); the tiles and the answer field back that up, so a
  // renamed wrapper alone doesn't hide an open puzzle. Only the error message on show counts: the rest stay hidden.
  const shown = (sel) => all(sel).filter(visible).map((el) => text(el)).filter(Boolean).join(' ');
  const recaptcha = {
    anchor: anchor ? { checked: anchor.getAttribute('aria-checked') === 'true', box: box(anchor), visible: visible(anchor) } : null,
    image: visible(one('#rc-imageselect')) || visible(one('.rc-imageselect-challenge'))
      || all('.rc-imageselect-tile').some(visible),
    audio: visible(one('#rc-audio')) || visible(one('.rc-audiochallenge-control')) || visible(one('#audio-response')),
    desc: text(one('.rc-imageselect-desc-wrapper') || one('.rc-imageselect-desc') || one('.rc-imageselect-desc-no-canonical')),
    tiles: all('.rc-imageselect-tile').filter(visible).length,
    selected: all('.rc-imageselect-tileselected').length,
    table: (one('table[class*="rc-imageselect-table"]') || {}).className || '',
    rateLimited: visible(one('.rc-doscaptcha-header')),
    error: ['.rc-audiochallenge-error-message', '.rc-imageselect-incorrect-response', '.rc-imageselect-error-select-more',
      '.rc-imageselect-error-dynamic-more', '.rc-imageselect-error-select-something'].map(shown).filter(Boolean).join(' | '),
    audioSrc: (one('#audio-source') || {}).src || (one('.rc-audiochallenge-tdownload-link') || {}).href || '',
  };

  const hcaptcha = {
    checkbox: one('#checkbox') ? { checked: one('#checkbox').getAttribute('aria-checked') === 'true',
      box: box(one('#checkbox')), visible: visible(one('#checkbox')) } : null,
    prompt: text(one('.prompt-text') || one('h2.prompt-text') || one('[class*="prompt-text"]')),
    tasks: all('.task-image, .task, .task-grid .image').filter(visible).length,
    canvas: all('canvas').filter(visible).length,
    submit: text(one('.button-submit')),
  };

  const geetest = {
    slider: visible(one('.geetest_btn, .geetest_slider_button, .geetest_slider')),
    bg: bgUrl(one('.geetest_bg')),
    slice: bgUrl(one('.geetest_slice_bg')),
    v3canvas: !!one('.geetest_canvas_bg, .geetest_canvas_slice'),
    panel: visible(one('.geetest_box, .geetest_panel_box, .geetest_widget')),
    title: text(one('.geetest_title, .geetest_tip_content, .geetest_text_tips'), 160),
    // Passed: GeeTest marks its widget with a *success* class and says so in its tip (v3 radar, v4 button).
    success: all('[class*="geetest_"][class*="success"]').some(visible)
      || /verification success|success|验证成功|通过/i.test(text(one('.geetest_radar_tip_content, .geetest_btn_click, .geetest_tip_content, .geetest_result_tip'), 80)),
  };

  const title = doc.title || '';
  // A firewall's outright refusal (no check to pass): Cloudflare 1020/1015, Akamai, Imperva/Incapsula, Sucuri,
  // DataDome hard blocks. oma-captcha treats it as blocked only when no solvable check is also on the page.
  const blockMatch = /sorry, you have been blocked|you are unable to access [a-z0-9.-]+\.[a-z]{2,}|error (?:code:? )?10(?:06|07|08|09|10|12|20)\b|error 1015|you are being rate limited|request unsuccessful\. incapsula incident|access denied - sucuri website firewall|you don't have permission to access .{0,80} on this server\.?\s*reference #|the owner of this website .{0,60}has banned/i.exec(body);
  return {
    url: location.href.slice(0, 500),
    title: title.slice(0, 200),
    width: innerWidth,
    height: innerHeight,
    // The layout's own size: Camoufox fakes innerWidth/innerHeight for its fingerprint, not these.
    clientWidth: doc.documentElement ? doc.documentElement.clientWidth : 0,
    clientHeight: doc.documentElement ? doc.documentElement.clientHeight : 0,
    dpr: window.devicePixelRatio || 1,
    cloudflare: /just a moment|attention required|checking your browser|un instant/i.test(title)
      || !!one('#challenge-form, #challenge-stage, #cf-challenge-running, #challenge-running'),
    blocked: blockMatch ? blockMatch[0].slice(0, 120) : '',
    turnstileHosts,
    turnstileSaid: window.omaTurnstileSaid.slice(-12),
    tokens, widgets, images, inputs, phrases, recaptcha, hcaptcha, geetest,
    slider: visible(one('[class*="slider" i] [class*="btn" i], [class*="slide" i][class*="button" i], .nc_iconfont.btn_slide, #nc_1_n1z')),
    pressHold: visible(one('#px-captcha')),
  };
}

const PROBE_SOURCE = `(${probeFrame.toString()})()`;

function httpError(status, message) {
  const error = new Error(message);
  error.statusCode = status;
  return error;
}

export function frameSpec(body = {}) {
  const spec = body.frame ?? null;
  if (spec === null || spec === undefined || spec === 'main') return { index: 0 };
  if (Number.isInteger(spec)) return { index: spec };
  if (typeof spec === 'object' && (Number.isInteger(spec.index) || typeof spec.urlIncludes === 'string'
    || typeof spec.name === 'string')) return spec;
  throw httpError(400, 'frame must be "main", a frame index, or {index|urlIncludes|name}');
}

const numbers = new WeakMap();

/** The page's frames by a number each keeps. Their places shift as adverts come and go between a scan and the next press. */
function framesOf(page) {
  if (!numbers.has(page)) numbers.set(page, { next: 0, of: new WeakMap() });
  const known = numbers.get(page), frames = new Map();
  for (const frame of page.frames()) {
    if (!known.of.has(frame)) known.of.set(frame, known.next++);
    frames.set(known.of.get(frame), frame);
  }
  return frames;
}

export function resolveFrame(page, spec) {
  const frames = framesOf(page);
  let frame;
  if (Number.isInteger(spec.index)) frame = frames.get(spec.index);
  else if (typeof spec.urlIncludes === 'string') frame = [...frames.values()].find((f) => f.url().includes(spec.urlIncludes));
  else if (typeof spec.name === 'string') frame = [...frames.values()].find((f) => f.name() === spec.name);
  if (!frame || frame.isDetached()) throw httpError(404, 'frame not found (the challenge may have closed or reloaded)');
  return frame;
}

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => {
    timer = setTimeout(() => reject(httpError(504, `${label} timed out after ${ms}ms`)), ms);
  })]).finally(() => clearTimeout(timer));
}

const probe = (frame) => withTimeout(frame.evaluate(PROBE_SOURCE), PROBE_TIMEOUT_MS, 'probe');

async function frameBox(frame, page) {
  if (frame === page.mainFrame()) return null;
  try {
    const element = await frame.frameElement();
    // A puzzle's frame can sit on the page hidden, with its full size, until the puzzle opens (Betabound's HubSpot form).
    return (await element.isVisible()) ? await element.boundingBox() : null;
  } catch {
    return null;
  }
}

/** The visible part of the page. Camoufox fakes innerWidth/innerHeight for its fingerprint, so the layout's size counts. */
async function viewOf(page) {
  return page.viewportSize() ?? page.mainFrame().evaluate(() => ({ width: document.documentElement.clientWidth,
    height: document.documentElement.clientHeight }));
}

/** Whether a press on this box lands: all of it is in the visible page, or its middle when it is too large to fit. */
export function onShow(box, view) {
  const fits = box.width <= view.width && box.height <= view.height;
  const at = fits ? box : { x: box.x + box.width / 2, y: box.y + box.height / 2, width: 0, height: 0 };
  return at.x >= -1 && at.y >= -1 && at.x + at.width <= view.width + 1 && at.y + at.height <= view.height + 1;
}

/** What lies over this point of a framed check (a cookie bar, a dialog), or ''. */
const coverOf = (outer, at) => outer.evaluate((el, { x, y }) => {
  if (el.tagName !== 'IFRAME') return '';
  let own = el;
  for (let root = own.getRootNode(); root.host; root = own.getRootNode()) own = root.host;
  const top = document.elementFromPoint(x, y);
  if (!top || top === own || own.contains(top) || top.contains(own)) return '';
  const word = typeof top.className === 'string' ? top.className.trim().split(/\s+/)[0] : '';
  return `${top.tagName.toLowerCase()}${top.id ? `#${top.id}` : word ? `.${word}` : ''}`.slice(0, 80);
}, at);

/** The element drawn at this place (a box in page coordinates, as the scan gives them), or null. */
async function elementAt(page, frame, box) {
  const offset = (await frameBox(frame, page)) ?? { x: 0, y: 0 };
  const handle = await frame.evaluateHandle((want) => Array.from(document.querySelectorAll('body *')).find((el) => {
    const own = el.getBoundingClientRect();
    return ['x', 'y', 'width', 'height'].every((side) => Math.abs(own[side] - want[side]) < 1.5);
  }) ?? null, { ...box, x: box.x - offset.x, y: box.y - offset.y });
  return handle.asElement();
}

/**
 * The button that closes the layer over this point (self-contained): its ×, "Close", "No thanks" or "Reject". Nothing else
 * in a cookie bar or a newsletter dialog is ever pressed.
 */
function closerAt({ x, y }) {
  const words = /^(?:[×✕✖╳x]|close|dismiss|skip|not now|maybe later|no,? ?thanks?\b.*|close (?:this )?(?:dialog|modal|popup|pop-up|banner|window|message)|(?:reject|decline|deny|refuse)(?: (?:all|optional|non-essential))?(?: cookies)?|i (?:don.t|do not) (?:agree|accept)|(?:use |accept )?(?:only )?(?:strictly )?(?:necessary|essential)(?: cookies)?(?: only)?|continue without accepting)$/i;
  const above = (el) => { const up = []; for (; el && el !== document.body; el = el.parentElement) up.push(el); return up; };
  const layer = above(document.elementFromPoint(x, y)).filter((el) => el.tagName === 'DIALOG' || getComputedStyle(el).position !== 'static').at(-1);
  const name = (el) => String(el.getAttribute('aria-label') || el.innerText || el.value || el.title || '').replace(/\s+/g, ' ').trim();
  const closers = Array.from(document.querySelectorAll('button, [role="button"], a, input[type="button"]')).filter((el) => {
    const box = el.getBoundingClientRect();
    const top = box.width > 0 ? document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) : null;
    return !!top && (top === el || el.contains(top)) && words.test(name(el));
  });
  // A dialog's backdrop can be a layer of its own, beside the dialog that has the buttons.
  return closers.find((el) => layer?.contains(el))
    ?? closers.find((el) => above(el).some((up) => up.matches('dialog, [role="dialog"], [aria-modal="true"]') || getComputedStyle(up).position === 'fixed')) ?? null;
}

/**
 * Scroll an element to the middle of the visible page, through every frame it sits in, unless it can be pressed where it
 * is, and close what still lies over it. A press outside the visible page lands on nothing and raises no error, and one
 * on a cookie bar or a newsletter dialog presses that instead: both used to read as the site refusing OMA.
 */
async function reveal(page, frame, element, across = 0.5) {
  const chain = [element];
  for (let at = frame; at !== page.mainFrame(); at = at.parentFrame()) chain.unshift(await at.frameElement());
  const view = await viewOf(page);
  let point;
  const look = async () => {
    const box = await element.boundingBox();
    const shown = !!box && onShow(box, view);
    point = box && { x: box.x + box.width * across, y: box.y + box.height / 2 };
    return { box, shown, over: shown ? await coverOf(chain[0], point) : '' };
  };
  let now = await look();
  if (!now.box || (now.shown && !now.over)) return { ...now, moved: false };
  for (const item of chain) await item.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }));
  // A page can load more as it scrolls, which moves things again: wait until it rests.
  for (let i = 0, last = null; i < 12; i += 1) {
    await page.waitForTimeout(150);
    const box = await element.boundingBox();
    if (box && last && Math.abs(box.x - last.x) < 1 && Math.abs(box.y - last.y) < 1) break;
    last = box;
  }
  now = await look();
  const ways = [() => page.keyboard.press('Escape'),
    async () => (await page.mainFrame().evaluateHandle(closerAt, point)).asElement()?.click({ timeout: 3000 })];
  for (const close of ways) {
    if (!now.over) break;
    await close().catch(() => {});
    await page.waitForTimeout(600);
    now = await look();
  }
  return { ...now, moved: true };
}

/** Where the revealed element is, or why nothing there can be pressed. */
function pressable({ box, shown, over, moved }, name) {
  if (!box) throw httpError(404, `no visible element for ${name}`);
  if (!shown) throw httpError(409, `the page does not scroll to ${name}`);
  if (over) throw httpError(409, `${over} covers ${name}`);
  return { box, moved };
}

function point(value, label) {
  const x = Number(value?.x), y = Number(value?.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw httpError(400, `${label} needs finite x and y`);
  return { x, y };
}

export function validateMouseSteps(steps) {
  if (!Array.isArray(steps) || steps.length === 0) throw httpError(400, 'steps must be a non-empty array');
  if (steps.length > MOUSE_MAX_STEPS) throw httpError(400, `at most ${MOUSE_MAX_STEPS} steps`);
  let waited = 0;
  return steps.map((step, i) => {
    const type = step?.type;
    if (type === 'move') return { type, ...point(step, `step ${i}`) };        // one step: Camoufox draws the path itself
    if (type === 'click') return { type, ...point(step, `step ${i}`), delay: Math.min(Math.max(Number(step.delay) || 60, 0), 400) };
    if (type === 'down' || type === 'up') return { type };
    if (type === 'wait') {
      const ms = Math.min(Math.max(Number(step.ms) || 0, 0), MOUSE_MAX_MS);
      waited += ms;
      if (waited > MOUSE_MAX_MS) throw httpError(400, `waits add up to more than ${MOUSE_MAX_MS}ms`);
      return { type, ms };
    }
    throw httpError(400, `step ${i}: type must be move, down, up, click or wait`);
  });
}

export async function register(app, ctx) {
  const { sessions, normalizeUserId, log } = ctx;
  const auth = typeof ctx.auth === 'function' ? ctx.auth() : (_req, _res, next) => next();
  const media = new WeakMap();
  const handovers = createHandovers({ log, probe });
  const turns = new WeakMap();

  function tabOf(userId, tabId) {
    const session = userId ? sessions.get(normalizeUserId(userId)) : null;
    if (session) for (const group of session.tabGroups.values()) if (group.has(tabId)) return group.get(tabId);
    return null;
  }

  // A page the owner's code brings back needs the files it had: the server says which ones an agent gave it.
  ctx.events?.on('tab:upload', ({ userId, tabId, paths }) => handovers.uploaded(tabOf(userId, tabId)?.page, paths ?? []));

  /** One hand-over step at a time on a page: the code can come while the page is still being filled in again. */
  function inTurn(page, work) {
    const turn = (turns.get(page) ?? Promise.resolve()).then(work, work);
    turns.set(page, turn.catch(() => {}));
    return turn;
  }

  /**
   * One movement of the mouse. All tabs of the browser share one input queue, so a movement it never answers would stop
   * every role's clicks until its page closes. Then this page is closed: the agent opens it again and nobody else waits.
   */
  async function steer(page, move) {
    try {
      return await withTimeout(move(page.mouse), MOUSE_STUCK_MS, 'the mouse');
    } catch (error) {
      if (error.statusCode !== 504) throw error;
      log('warn', 'oma-captcha: the mouse got stuck, so its page was closed');
      await page.close().catch(() => {});
      throw httpError(410, 'the mouse got stuck and its page has been closed');
    }
  }

  function tabFor(req) {
    const userId = req.body?.userId ?? req.query?.userId;
    if (!userId) throw httpError(400, 'userId required');
    const session = sessions.get(normalizeUserId(userId));
    if (!session) throw httpError(404, 'session not found');
    session.lastAccess = Date.now();
    for (const group of session.tabGroups.values()) {
      if (group.has(req.params.tabId)) {
        const tabState = group.get(req.params.tabId);
        tabState.toolCalls = (tabState.toolCalls || 0) + 1;
        if (!tabState.page || tabState.page.isClosed()) throw httpError(410, 'tab closed');
        return tabState;
      }
    }
    throw httpError(404, 'tab not found');
  }

  function watch(page) {
    if (media.has(page)) return media.get(page);
    const kept = [];
    media.set(page, kept);
    page.on('response', async (response) => {
      try {
        const url = response.url();
        const type = response.headers()['content-type'] || '';
        if (!isChallengeMedia(url, type)) return;
        const body = await response.body();
        if (!body || body.length > MEDIA_MAX_BYTES) return;
        kept.push({ url: url.slice(0, 2000), type, at: Date.now(), size: body.length, data: body.toString('base64') });
        while (kept.length > MEDIA_KEEP) kept.shift();
      } catch { /* a response without a body (redirect, aborted) is not media */ }
    });
    return kept;
  }

  const route = (method, path, handler) => app[method](`/tabs/:tabId/captcha/${path}`, auth, async (req, res) => {
    try {
      res.json(await handler(req, tabFor(req)));
    } catch (error) {
      const status = error.statusCode || 500;
      if (status >= 500) log('warn', 'oma-captcha route failed', { path, error: error.message });
      res.status(status).json({ error: error.message });
    }
  });

  route('get', 'scan', async (_req, tab) => {
    const page = tab.page;
    watch(page);
    // A page full of adverts can hold more frames than are read: the page itself and the checks' own frames come first.
    const rank = (frame) => (frame === page.mainFrame() ? 0 : CHALLENGE_MEDIA.test(frame.url()) ? 1 : 2);
    const picked = [...framesOf(page)].filter(([, frame]) => !frame.isDetached())
      .sort(([, a], [, b]) => rank(a) - rank(b)).slice(0, MAX_FRAMES).sort(([a], [b]) => a - b);
    const frames = await Promise.all(picked.map(async ([index, frame]) => {
      const item = { index, url: frame.url().slice(0, 500), name: frame.name(), main: frame === page.mainFrame(),
        box: await frameBox(frame, page) };
      try {
        item.facts = await probe(frame);
      } catch (error) {
        item.error = String(error.message || error).slice(0, 200);
      }
      return item;
    }));
    return { url: page.url(), viewport: page.viewportSize(), frames };
  });

  route('post', 'eval', async (req, tab) => {
    const expression = req.body?.expression;
    if (typeof expression !== 'string' || !expression.trim()) throw httpError(400, 'expression required');
    const frame = resolveFrame(tab.page, frameSpec(req.body));
    return { result: await withTimeout(frame.evaluate(expression), 15000, 'eval') };
  });

  route('post', 'locate', async (req, tab) => {
    const selector = req.body?.selector;
    if (typeof selector !== 'string' || !selector.trim()) throw httpError(400, 'selector required');
    const frame = resolveFrame(tab.page, frameSpec(req.body));
    const items = [];
    const locator = frame.locator(selector);
    const count = Math.min(await locator.count(), 64);
    for (let i = 0; i < count; i++) {
      const element = locator.nth(i);
      const box = await element.boundingBox({ timeout: 2000 }).catch(() => null);
      const text = await element.innerText({ timeout: 1000 }).catch(() => '');
      items.push({ index: i, box, visible: !!box && box.width > 1 && box.height > 1, text: String(text).slice(0, 200) });
    }
    return { items };
  });

  // Scroll a frame's widget, or what is drawn at a box, to where it can be pressed. The tick box is at a widget's left.
  route('post', 'reveal', async (req, tab) => {
    const page = tab.page, frame = resolveFrame(page, frameSpec(req.body)), at = req.body?.box;
    if (!at && frame === page.mainFrame()) throw httpError(400, 'name a frame of the page, or a box');
    if (!at) return pressable(await reveal(page, frame.parentFrame(), await frame.frameElement(), 0.1), 'the check');
    const element = await elementAt(page, frame, { ...point(at, 'box'), width: Number(at.width), height: Number(at.height) });
    if (!element) throw httpError(404, 'nothing is drawn at that place now');
    return pressable(await reveal(page, frame, element), 'the check');
  });

  route('post', 'click', async (req, tab) => {
    const selector = req.body?.selector;
    if (typeof selector !== 'string' || !selector.trim()) throw httpError(400, 'selector required');
    const frame = resolveFrame(tab.page, frameSpec(req.body));
    const index = Number.isInteger(req.body?.index) ? req.body.index : 0;
    const element = await frame.locator(selector).nth(index).elementHandle({ timeout: 4000 }).catch(() => null);
    if (!element) throw httpError(404, `no visible element for ${selector}`);
    const { box, moved } = pressable(await reveal(tab.page, frame, element), selector);
    // A point inside the element but off its exact centre, as a person's click would be.
    const x = box.x + box.width * (0.35 + Math.random() * 0.3);
    const y = box.y + box.height * (0.35 + Math.random() * 0.3);
    await steer(tab.page, (mouse) => mouse.move(x, y));
    await tab.page.waitForTimeout(60 + Math.floor(Math.random() * 120));
    await steer(tab.page, (mouse) => mouse.click(x, y, { delay: 40 + Math.floor(Math.random() * 60) }));
    return { ok: true, x, y, moved };
  });

  route('post', 'mouse', async (req, tab) => {
    const steps = validateMouseSteps(req.body?.steps);
    const page = tab.page, view = await viewOf(page);
    let at = null;
    for (const step of steps) {
      if (step.type === 'move' || step.type === 'click') at = { x: step.x, y: step.y, width: 0, height: 0 };
      if (at && (step.type === 'click' || step.type === 'down') && !onShow(at, view)) {
        throw httpError(409, `a press at ${Math.round(at.x)},${Math.round(at.y)} is outside the visible page: reveal it first`);
      }
    }
    for (const step of steps) {
      if (step.type === 'move') await steer(page, (mouse) => mouse.move(step.x, step.y));
      else if (step.type === 'down') await steer(page, (mouse) => mouse.down());
      else if (step.type === 'up') await steer(page, (mouse) => mouse.up());
      else if (step.type === 'click') await steer(page, (mouse) => mouse.click(step.x, step.y, { delay: step.delay }));
      else if (step.type === 'wait') await page.waitForTimeout(step.ms);
    }
    return { ok: true, steps: steps.length };
  });

  route('post', 'shot', async (req, tab) => {
    const page = tab.page;
    let buffer, box;
    if (req.body?.clip) {
      const clip = req.body.clip;
      box = { ...point(clip, 'clip'), width: Number(clip.width), height: Number(clip.height) };
      if (!(box.width > 0 && box.height > 0)) throw httpError(400, 'clip needs a positive width and height');
      buffer = await page.screenshot({ type: 'png', clip: box });
    } else {
      const frame = resolveFrame(page, frameSpec(req.body));
      const element = typeof req.body?.selector === 'string'
        ? frame.locator(req.body.selector).nth(Number.isInteger(req.body.index) ? req.body.index : 0)
        : null;
      if (element) {
        box = await element.boundingBox({ timeout: 4000 }).catch(() => null);
        if (!box) throw httpError(404, `no visible element for ${req.body.selector}`);
        buffer = await element.screenshot({ type: 'png', timeout: 8000 });
      } else if (frame !== page.mainFrame()) {
        const handle = await frame.frameElement();
        box = await handle.boundingBox();
        if (!box) throw httpError(404, 'frame is not visible');
        buffer = await handle.screenshot({ type: 'png', timeout: 8000 });
      } else {
        buffer = await page.screenshot({ type: 'png' });
        box = { x: 0, y: 0, ...(page.viewportSize() || {}) };
      }
    }
    return { box, png: buffer.toString('base64') };
  });

  route('post', 'fetch', async (req, tab) => {
    const url = req.body?.url;
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) throw httpError(400, 'an http(s) url is required');
    const frame = resolveFrame(tab.page, frameSpec(req.body));
    const result = await withTimeout(frame.evaluate(async ({ target, max }) => {
      const response = await fetch(target, { credentials: 'include' });
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length > max) return { status: response.status, tooLarge: bytes.length };
      let binary = '';
      for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return { status: response.status, type: response.headers.get('content-type') || '', data: btoa(binary) };
    }, { target: url, max: FETCH_MAX_BYTES }), 20000, 'fetch');
    if (result.tooLarge) throw httpError(413, `response is ${result.tooLarge} bytes`);
    return result;
  });

  route('get', 'media', async (req, tab) => {
    const kept = watch(tab.page);
    const since = Number(req.query?.since) || 0;
    const kind = req.query?.kind;
    return { media: kept.filter((item) => item.at > since && (!kind || item.type.startsWith(kind)
      || (kind === 'audio' && /\.(mp3|wav|ogg|m4a)(\?|$)/i.test(item.url)))) };
  });

  route('post', 'handover', (req, tab) => inTurn(tab.page, () => handovers.prepare({ page: tab.page, userId: normalizeUserId(req.body.userId),
    submit: String(req.body.submit ?? '').slice(0, 120), kind: String(req.body.kind ?? '') })));

  route('post', 'handover/restore', (req, tab) => inTurn(tab.page, () => handovers.restore({ page: tab.page,
    userId: normalizeUserId(req.body.userId), id: req.body.id })));

  route('post', 'handover/finish', (req, tab) => inTurn(tab.page, () => handovers.finish({ page: tab.page,
    userId: normalizeUserId(req.body.userId), id: req.body.id, code: req.body.code, send: req.body.send !== false })));

  route('post', 'handover/look', (req, tab) => inTurn(tab.page, () => handovers.look({ page: tab.page, url: req.body.url,
    kind: req.body.kind, sitekey: req.body.sitekey })));

  log('info', 'oma-captcha plugin ready');
}

export default register;
