/**
 * A check the owner ticks in their own browser, on a page that stays in OMA's.
 *
 * Turnstile, reCAPTCHA and hCaptcha end the same way: the widget gives the page a one-time code, and the page sends that
 * code with its form. When a check refuses OMA's browser, the owner ticks it on the same site in their own browser and OMA
 * gets the code. Nothing else moves: the sign-in, the cookies and the filled form stay here, and OMA sends the form.
 * reCAPTCHA v3 has no widget: it only scores the browser. Its code comes from the owner's the same way, without a tick.
 *
 *   prepare   load the page again with a stand-in for the check's script and put back what was filled in. The stand-in has
 *             the script's own functions but runs no check: it says what the page asked for and waits for a code. A page
 *             that shows its check only after a step answers `later`: the agent takes the step again and asks once more
 *   restore   the same in a new tab, seconds before the owner's code comes. A page can stay closed while it waits for them
 *   finish    give the code to the page the way the real script does, then press the form's own button
 *   look      the pages of the site on which the owner can pass a check: OMA has it come up on each one first, like somebody
 *             who isn't signed in and with what their bookmark does
 *
 * What was typed (a password too) stays in this process and is never part of an answer. It is gone when the browser server
 * restarts; OMA then has the page filled in again by the agent.
 */

const KEEP_MS = 26 * 60 * 60 * 1000;
const KEEP_MOST = 40;
const HOPELESS_MS = 60 * 60 * 1000;
const MISSES = 3;
const ASK_TIMEOUT_MS = 15000;
const FIELD_TIMEOUT_MS = 4000;
const RESULT_TIMEOUT_MS = 20000;
const STEADY_TIMEOUT_MS = 9000;
// Looking for the owner's page: to open one, for the check to come up there, for its box to show, and until no other page is
// begun. Together they stay below the 90 seconds that OMA waits for the answer.
const OPEN_TIMEOUT_MS = 12000;
const BOX_TIMEOUT_MS = 10000;
const SHOW_TIMEOUT_MS = 3000;
const LOOK_MS = 40000;
const LINKS_MOST = 4;
const UNSURE_MOST = 3;
const NAMED_TIMEOUT_MS = 1500;
const TEXT_MAX = 1500;
// The stand-in's own words on the page, which change as the code comes: no part of what the site says.
const BOX = /The owner ticks this check in their own browser\. OMA adds it here\. Leave this box alone\.|The check is done\./g;

const SCRIPTS = {
  turnstile: /^https:\/\/challenges(?:\.fed)?\.cloudflare\.com\/turnstile\/v0\/(?:[^?#]*\/)?api\.js(?:[?#]|$)/i,
  recaptcha: /^https:\/\/(?:www\.)?(?:google\.com|recaptcha\.net)\/recaptcha\/(?:api|enterprise)\.js(?:[?#]|$)/i,
  hcaptcha: /^https:\/\/(?:js\.|www\.)?hcaptcha\.com\/1\/(?:secure-)?api\.js(?:[?#]|$)/i,
};

// The script a page without the check gets it from, and the frame its box is drawn in.
const LIBRARY = {
  turnstile: 'https://challenges.cloudflare.com/turnstile/v0/api.js',
  recaptcha: 'https://www.google.com/recaptcha/api.js',
  hcaptcha: 'https://js.hcaptcha.com/1/api.js',
};
const ENTERPRISE = 'https://www.google.com/recaptcha/enterprise.js';
const FRAMES = {
  turnstile: /^https:\/\/challenges(?:\.fed)?\.cloudflare\.com\//i,
  recaptcha: /^https:\/\/(?:www\.)?(?:google\.com|recaptcha\.net)\/recaptcha\/(?:api2|enterprise)\//i,
  hcaptcha: /^https:\/\/(?:[\w-]+\.)*hcaptcha\.com\//i,
};
// Of those frames, the one that shows a box. The others are invisible, or wait hidden for a puzzle.
const BOXES = { turnstile: /./, recaptcha: /\/anchor\?(?!.*\bsize=invisible)/, hcaptcha: /[#&]frame=checkbox(?!-)/ };
// What a page has to let in for a check. For a frame it forbids, a browser names only the other site.
const NEEDS = {
  turnstile: '^https://challenges(\\.fed)?\\.cloudflare\\.com',
  recaptcha: '^https://(www\\.)?(google\\.com|recaptcha\\.net)(/recaptcha/|/?$)|^https://www\\.gstatic\\.com/recaptcha/',
  hcaptcha: '^https://([\\w-]+\\.)*hcaptcha\\.com',
};
// Pages every site has and shows without a sign-in.
const PLAIN = ['/robots.txt', '/'];

/** The check a script address belongs to, or null. */
export function checkOf(url) {
  return Object.keys(SCRIPTS).find((kind) => SCRIPTS[kind].test(String(url))) ?? null;
}

/**
 * Runs in the page in place of the check's own script, so it must stay self-contained (it is sent as text). It offers the
 * functions pages use, writes what they asked for on <html data-oma-check-KIND>, and hands on the code put on
 * <html data-oma-code-KIND> to the widget it names: its answer field, its callback, and whoever waits for execute().
 */
export function standIn(kind, address) {
  const query = new URL(address).searchParams;
  const root = document.documentElement;
  // A page can load the script twice (its theme and its form plugin each bring one): one stand-in keeps all the widgets.
  const key = Symbol.for(`oma-check-${kind}`);
  if (window[key]) { window[key](query, address); return; }

  const widgets = [];
  const compat = kind === 'turnstile' && query.get('compat') === 'recaptcha';
  const fieldNames = kind === 'hcaptcha' ? ['h-captcha-response', 'g-recaptcha-response']
    : kind === 'recaptcha' || compat ? ['g-recaptcha-response'] : ['cf-turnstile-response'];
  const selector = kind === 'hcaptcha' ? '.h-captcha' : kind === 'recaptcha' || compat ? '.g-recaptcha' : '.cf-turnstile';

  const run = (fn, ...args) => {
    const call = typeof fn === 'string' ? fn.split('.').reduce((at, name) => at?.[name], window) : fn;
    if (typeof call === 'function') call(...args);
  };
  const tell = () => root.setAttribute(`data-oma-check-${kind}`, JSON.stringify(widgets.map((w) => ({
    n: w.n, sitekey: w.sitekey, action: w.action, cdata: w.cdata, invisible: w.invisible, asked: w.asked, resets: w.resets,
    given: !!w.code, gone: w.gone, enterprise: w.enterprise, score: w.score }))));
  const place = (at) => {
    if (typeof at !== 'string') return at;
    const byId = document.getElementById(at.replace(/^#/, ''));
    if (byId) return byId;
    try { return document.querySelector(at); } catch { return null; }
  };
  const pick = (id) => {
    if (id === undefined || id === null) return widgets.find((w) => !w.gone && !w.score) ?? widgets.find((w) => !w.gone);
    return widgets.find((w) => w.id === id || String(w.id) === String(id) || (w.el && (w.el === id || w.el === place(id))));
  };
  const isButton = (el) => /^(BUTTON|INPUT)$/.test(el.tagName);

  function add(container, options = {}, extra = {}) {
    const el = place(container);
    const n = widgets.length;
    const invisible = options.size === 'invisible' || !!extra.score
      || (kind === 'turnstile' && (options.appearance === 'interaction-only' || options.execution === 'execute'));
    // Pages count on reCAPTCHA's own numbers: its first box is 0, whatever scores beside it.
    const id = kind !== 'recaptcha' ? `oma-check-${n}` : extra.score ? 100000 + n : widgets.filter((other) => !other.score).length;
    const w = { n, id, el, options, sitekey: String(options.sitekey ?? ''),
      action: String(options.action ?? ''), cdata: String(options.cData ?? options.cdata ?? ''), invisible,
      // A widget that is on show asks at once; one that runs on demand asks when the page starts it.
      asked: !(options.size === 'invisible' || options.execution === 'execute' || extra.score), waiting: [], fields: [],
      code: '', resets: 0, gone: false, enterprise: !!extra.enterprise, score: !!extra.score };
    widgets.push(w);
    el?.setAttribute('data-oma-widget', `${kind}-${n}`);
    if (el && options['response-field'] !== false) {
      for (const name of fieldNames) {
        const field = document.createElement(kind === 'turnstile' ? 'input' : 'textarea');
        if (kind === 'turnstile') field.type = 'hidden';
        field.name = kind === 'turnstile' && !compat && options['response-field-name'] ? options['response-field-name'] : name;
        if (!document.getElementById(field.name)) field.id = field.name;
        field.style.display = 'none';
        w.fields.push(field);
        (isButton(el) ? el.parentElement ?? el : el).append(field);
      }
    }
    // A Turnstile that shows itself only when it needs a person needs one now. Without a box, OMA's agent waited for it
    // to come (index.dodopayments.com, 29 December).
    if (el && options.size !== 'invisible' && !extra.score && !isButton(el)) {
      const box = document.createElement('div');
      box.setAttribute('role', 'note');
      box.style.cssText = 'width:300px;min-height:63px;box-sizing:border-box;border:1px dashed #888;padding:10px;'
        + 'font:13px/1.4 sans-serif;color:#222;background:#fafafa;text-align:left';
      box.textContent = 'The owner ticks this check in their own browser. OMA adds it here. Leave this box alone.';
      el.append(box);
      w.box = box;
    }
    // The invisible kind can sit on the form's own button: the press starts the check, and its answer sends the form.
    if (el && isButton(el)) el.addEventListener('click', (event) => { if (!w.code) { event.preventDefault(); start(w); } });
    tell();
    return w;
  }

  /** The score a page asks for by its site key. It says what for (its action) as it asks, often only as the form is sent. */
  function scored(sitekey, enterprise, action) {
    const w = widgets.find((own) => own.score && own.sitekey === sitekey) ?? add(null, { sitekey, size: 'invisible' }, { enterprise, score: true });
    if (action) w.action = String(action);
    return w;
  }

  function start(w) {
    w.asked = true;
    tell();
    if (w.code) give(w, w.code);
  }

  function give(w, code) {
    w.code = code;
    for (const field of w.fields) {
      field.value = code;
      for (const type of ['input', 'change']) {
        try {                                  // a page can put its own Event in the browser's place (madewithreactjs.com)
          const event = document.createEvent('Event');
          event.initEvent(type, true, false);
          field.dispatchEvent(event);
        } catch { /* the field holds the code, and the callback below tells the page */ }
      }
    }
    if (w.box) w.box.textContent = 'The check is done.';
    tell();
    run(w.options.callback, code);
    for (const done of w.waiting.splice(0)) done(code);
  }

  const render = (container, options, extra) => add(container, options, extra).id;
  const answer = (id) => pick(id)?.code || (kind === 'turnstile' ? undefined : '');
  const reset = (id) => {
    const w = pick(id);
    if (!w) return;
    w.code = '';
    w.resets += 1;
    for (const field of w.fields) field.value = '';
    tell();
  };
  const remove = (id) => {
    const w = pick(id);
    if (!w) return;
    w.gone = true;
    for (const node of [...w.fields, w.box]) node?.remove();
    tell();
  };
  const soon = (w) => new Promise((done) => { w.waiting.push(done); start(w); });
  const ready = (fn) => { setTimeout(() => run(fn), 0); };

  if (kind === 'turnstile') {
    window.turnstile = { render, getResponse: answer, reset, remove, ready, isExpired: () => false,
      execute: (at, options) => { start(pick(at) ?? add(at, { ...options, execution: 'execute' })); } };
    if (compat) window.grecaptcha = { ...window.turnstile, getResponse: (id) => answer(id) ?? '' };
  } else if (kind === 'hcaptcha') {
    window.hcaptcha = { render, getResponse: answer, getRespKey: () => '', reset, remove, close() {}, setData() {}, ready,
      execute: (id, options) => {
        const w = pick(id);
        if (!options?.async) { if (w) start(w); return undefined; }
        return w ? soon(w).then((response) => ({ response, key: '' })) : Promise.reject(new Error('missing-captcha'));
      } };
    if (query.get('recaptchacompat') !== 'off' && !window.grecaptcha) window.grecaptcha = window.hcaptcha;
  } else {
    const make = (enterprise) => ({ render: (at, options) => render(at, options, { enterprise }), getResponse: answer, reset, ready,
      execute: (id, options) => {
        // reCAPTCHA v3 names a site key and an action: no widget, only a score. The invisible v2 names its widget.
        const byKey = typeof id === 'string' && !pick(id);
        const w = byKey ? scored(id, enterprise, options?.action) : pick(id);
        return w ? soon(w) : Promise.reject(new Error('No reCAPTCHA clients exist.'));
      } });
    window.grecaptcha = Object.assign(window.grecaptcha ?? {}, make(/\/enterprise\.js/i.test(address)), { enterprise: make(true) });
  }

  function own() {
    for (const el of document.querySelectorAll(selector)) {
      if (widgets.some((w) => w.el === el) || !el.dataset.sitekey) continue;
      const options = {};
      for (const [name, value] of Object.entries(el.dataset)) {
        options[name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)] = value === 'false' ? false : value;
      }
      if (kind === 'recaptcha' && isButton(el)) options.size = 'invisible';
      add(el, options);
    }
  }
  const begin = (asked, from) => {
    // The address of reCAPTCHA v3's script brings its site key, long before the page asks for a score.
    const named = kind === 'recaptcha' ? asked.get('render') : null;
    if (named && !/^(explicit|onload)$/.test(named)) scored(named, /\/enterprise\.js/i.test(from));
    const go = () => {
      if (asked.get('render') !== 'explicit') own();
      if (asked.get('onload')) run(asked.get('onload'));
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go, { once: true });
    else setTimeout(go, 0);
  };
  window[key] = begin;
  tell();                                      // the kinds without a box ask only as the form is sent: say it is here
  begin(query, address);

  new MutationObserver(() => {
    const text = root.getAttribute(`data-oma-code-${kind}`);
    if (!text) return;
    root.removeAttribute(`data-oma-code-${kind}`);
    const { n, code } = JSON.parse(text);
    const w = widgets.find((item) => item.n === n);
    if (w) give(w, code);
  }).observe(root, { attributes: true, attributeFilter: [`data-oma-code-${kind}`] });
}

/** What the stand-ins on this page were asked for (self-contained), and which of it is on show, in a form someone filled. */
export function readChecks() {
  const kinds = [], checks = [];
  for (const { name, value } of Array.from(document.documentElement.attributes)) {
    if (!name.startsWith('data-oma-check-')) continue;
    const kind = name.slice('data-oma-check-'.length);
    kinds.push(kind);
    for (const widget of JSON.parse(value)) {
      const el = document.querySelector(`[data-oma-widget="${kind}-${widget.n}"]`);
      const typed = Array.from(el?.closest('form')?.elements ?? [])
        .filter((field) => /^(text|email|url|password|tel|search|textarea|file)$/.test(field.type) && field.value);
      checks.push({ kind, ...widget, shown: !!el && el.getClientRects().length > 0, typed: typed.length });
    }
  }
  return { kinds, checks };
}

/** Cloudflare's page in front of the whole site ("Just a moment..."). Its pass belongs to one browser: no code opens it. */
export function isWall() {
  return /^(just a moment|attention required)/i.test(document.title)
    || !!document.querySelector('#challenge-form, #challenge-stage, #challenge-running, #cf-challenge-running');
}

/** Whether the page has one of the checks at all (self-contained). Asked first, because loading a page again empties its form. */
export function hasCheck() {
  return !!document.querySelector('.cf-turnstile, .g-recaptcha, .h-captcha, [name="cf-turnstile-response"], [name^="g-recaptcha-response"], '
    + '[name="h-captcha-response"], script[src*="challenges.cloudflare.com/turnstile/"], script[src*="/recaptcha/"], script[src*="hcaptcha.com/"], '
    + 'iframe[src*="challenges.cloudflare.com/"], iframe[src*="/recaptcha/"], iframe[src*="hcaptcha.com/"]');
}

/**
 * What is filled in on this page; or, given the key and place of one of those fields, its element as the page is now.
 * Self-contained: it is sent into the page. Values stay in this process.
 */
export function fieldsOf(wanted) {
  const seen = new Map(), fields = [], hidden = [];
  const text = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
  const shown = (el) => {
    if (!el) return false;
    const box = el.getBoundingClientRect(), style = getComputedStyle(el);
    return box.width > 0 && box.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  };
  const label = (el) => text(el.labels?.[0]?.textContent || el.getAttribute('aria-label') || el.getAttribute('placeholder')
    || el.getAttribute('name') || el.closest('label')?.textContent || el.type || el.getAttribute('role')).slice(0, 80);
  for (const el of document.querySelectorAll('input, textarea, select, [contenteditable=""], [contenteditable="true"], '
    + '[role="checkbox"], [role="switch"], [role="radio"], [role="combobox"], button[aria-haspopup="listbox"]')) {
    const type = (el.getAttribute('type') || '').toLowerCase(), role = el.getAttribute('role'), input = el.tagName === 'INPUT';
    if (input && ['submit', 'button', 'reset', 'image'].includes(type)) continue;
    if (/^(cf-turnstile|g-recaptcha|h-captcha)-response/.test(el.getAttribute('name') || '')) continue;
    if (input && type === 'hidden') { hidden.push({ name: el.name, filled: el.value !== '' }); continue; }
    let sort, value;
    if (input && type === 'file') [sort, value] = ['file', () => Array.from(el.files ?? [], (file) => file.name)];
    else if (input && (type === 'checkbox' || type === 'radio')) [sort, value] = ['choice', () => el.checked];
    else if (input || el.tagName === 'TEXTAREA') [sort, value] = ['text', () => el.value];
    else if (el.tagName === 'SELECT') [sort, value] = ['select', () => Array.from(el.selectedOptions, (option) => option.value)];
    else if (['checkbox', 'switch', 'radio'].includes(role)) [sort, value] = ['toggle', () => el.getAttribute('aria-checked') === 'true'];
    else if (el.isContentEditable) [sort, value] = ['rich', () => el.innerText.trim()];
    else [sort, value] = ['list', () => text(el.textContent)];
    // A styled tick box or file button often hides the real one, which still holds the choice. What has nothing on show
    // that stands for it belongs to a closed dialog or another tab of the page: nobody filled that in.
    if (!(sort === 'file' || shown(el) || (sort === 'choice' && (shown(el.labels?.[0]) || shown(el.parentElement))))) continue;
    const key = [sort, el.tagName, type, el.getAttribute('name') || '', el.getAttribute('placeholder') || '',
      el.getAttribute('aria-label') || '', sort === 'choice' ? el.value : ''].join('|');
    const nth = seen.get(key) ?? 0;
    seen.set(key, nth + 1);
    if (!wanted) fields.push({ key, nth, sort, label: label(el) || text(el.textContent).slice(0, 80), value: value() });
    else if (key === wanted.key && nth === wanted.nth) return el;
  }
  return wanted ? null : { fields, hidden };
}

/** The form's own send button (self-contained): the one with the given words, else the one of the form with the check. */
export function findButton(words) {
  const text = (el) => String(el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
  const shown = (el) => { const box = el.getBoundingClientRect(); return box.width > 0 && box.height > 0; };
  const all = Array.from(document.querySelectorAll('button, input[type="submit"], input[type="button"], [role="button"]')).filter(shown);
  const fields = Array.from(document.querySelectorAll('[name="cf-turnstile-response"], [name="g-recaptcha-response"], [name="h-captcha-response"]'));
  // A check that only scores has no field in its form, so without one it is the form that was filled in.
  const typed = (el) => Array.from(el.elements).filter((field) => /^(text|email|url|tel|textarea)$/.test(field.type) && field.value).length;
  const form = [...fields, document.querySelector('input[type="password"]')].map((el) => el?.closest('form'))
    .find((el) => el && shown(el)) ?? Array.from(document.forms).filter((el) => shown(el) && typed(el)).sort((a, b) => typed(b) - typed(a))[0] ?? null;
  const near = (list) => list.find((el) => form && (form.contains(el) || el.form === form)) ?? list[0] ?? null;
  const wanted = String(words ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (wanted) {
    return near(all.filter((el) => text(el).toLowerCase() === wanted)) ?? near(all.filter((el) => text(el).toLowerCase().includes(wanted)));
  }
  return all.filter((el) => form && el.form === form && el.type === 'submit').at(-1) ?? null;
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const words = (seen) => seen.text.replace(BOX, '').replace(/\s+/g, ' ').trim();
const name = (path) => String(path).split('/').at(-1);

/** What of the saved form is not on the page now, by label. */
export function missingFrom(saved, now, uploads = []) {
  const at = new Map(now.fields.map((field) => [`${field.key}#${field.nth}`, field]));
  const missing = [];
  for (const field of saved.fields) {
    const own = at.get(`${field.key}#${field.nth}`);
    const empty = field.value === '' || field.value === false || (Array.isArray(field.value) && !field.value.length);
    if (!own ? !empty : !same(own.value, field.value)) missing.push(field.label);
  }
  for (const field of saved.hidden) {
    // A picker often keeps its choice in a hidden field. Its value can differ per visit, so only an empty one counts.
    if (field.filled && field.name && now.hidden.some((own) => own.name === field.name && !own.filled)
      && !now.hidden.some((own) => own.name === field.name && own.filled)) missing.push(field.name);
  }
  // A page can take a file and clear its own field again: what was uploaded but is on no field may be lost.
  const kept = new Set(saved.fields.filter((field) => field.sort === 'file').flatMap((field) => field.value));
  for (const path of uploads) if (!kept.has(name(path))) missing.push(`file ${name(path)}`);
  return [...new Set(missing.filter(Boolean))];
}

/**
 * The check a person's code is for, among all the page asked for: one a person can tick, not given yet, on show, started,
 * and in the form that was filled in. A page can hold the same check twice, or a second kind for its newsletter. One that
 * only scores comes last: many sites have it on every page, beside the check that matters.
 */
export function chosen(checks, { kind = '', sitekey = '', score } = {}) {
  const worth = (check) => [!check.score, !check.given, check.sitekey === sitekey, check.shown, check.asked, check.typed, check.n].map(Number);
  return checks.filter((check) => !check.gone && (!kind || check.kind === kind) && (score === undefined || !!check.score === score))
    .sort((a, b) => worth(b).map((value, i) => value - worth(a)[i]).find((step) => step !== 0) ?? 0)[0] ?? null;
}

/**
 * Runs in the page and has a check come up there the way the owner's bookmark does it (`send-to-oma.ts` in oma-console: keep the
 * two alike), so it must stay self-contained (it is sent as text). What came of it is on <html data-oma-box>: `drawn` for its
 * box, `passed` for a code, which is dropped, `no` when the check doesn't work at this address, or `failed`.
 */
export function bringUp({ kind, sitekey, action, cdata, enterprise, invisible, score }, library) {
  const root = document.documentElement, say = (word) => root.setAttribute('data-oma-box', word);
  const place = document.createElement('div');
  place.id = 'oma-look';
  place.style.cssText = 'position:fixed;top:8px;left:8px;width:320px;min-height:66px;z-index:1999999999;background:#fff';
  (kind === 'hcaptcha' ? document.body : root).append(place);
  const draw = () => {
    const checks = kind === 'turnstile' ? window.turnstile : kind === 'hcaptcha' ? window.hcaptcha
      : enterprise ? window.grecaptcha?.enterprise : window.grecaptcha;
    if (score) {
      if (!checks?.execute) return false;
      checks.ready(() => { try { checks.execute(sitekey, action ? { action } : {}).then(() => say('passed'), () => say('failed')); } catch { say('no'); } });
      return true;
    }
    if (!checks?.render) return false;
    const options = { sitekey, callback: () => say('passed') };
    if (kind === 'turnstile') {
      if (action) options.action = action;
      if (cdata) options.cData = cdata;
      // It doesn't know this key or this address. Its other errors are about OMA's browser, which it refuses anyway.
      options['error-callback'] = (code) => { if (/^(110[0-4]|400)/.test(String(code))) say('no'); return true; };
    } else if (invisible) options.size = 'invisible';
    try {
      const widget = checks.render(place, options);
      if (widget === undefined) return false;
      say('drawn');
      if (options.size) checks.execute(widget);
      return true;
    } catch { return false; }
  };
  if (draw()) return;
  const script = document.createElement('script');
  const look = setInterval(() => { if (draw()) clearInterval(look); }, 250);
  script.onerror = () => { clearInterval(look); say('failed'); };
  try { script.src = library; root.append(script); } catch { clearInterval(look); say('no'); }
}

/** Has the page load `script` once, which brings the check up. `said`: what came of it; `barred`: the page forbids something the
 *  check `needs`; `kept`: the bookmark still finds what it needs in the page's address (self-contained). */
export function askForBox({ script, needs }) {
  const root = document.documentElement, say = (word) => root.setAttribute('data-oma-box', word);
  if (!root.hasAttribute('data-oma-box')) {
    say('asked');
    document.addEventListener('securitypolicyviolation', ({ blockedURI, disposition }) => {
      if (disposition === 'enforce' && new RegExp(needs, 'i').test(blockedURI)) root.setAttribute('data-oma-barred', '');
    });
    const el = document.createElement('script');
    el.onerror = () => say('failed');
    try { el.src = script; root.append(el); } catch { say('no'); }
  }
  return { said: root.getAttribute('data-oma-box'), barred: root.hasAttribute('data-oma-barred'), kept: location.hash.startsWith('#oma=') };
}

/** Whether a check's frame is the one `bringUp` had drawn, and not the site's own (self-contained). */
export function isOurs(frame) {
  for (let el = frame; el; el = el.parentElement ?? el.getRootNode().host) if (el.id === 'oma-look') return true;
  return false;
}

/** Whether a check says in its own box that its key doesn't belong to this site, as reCAPTCHA does (self-contained). */
export function isRefused() {
  return !!document.querySelector('.rc-anchor-error-message');
}

/** The other pages of its site that this one links to, those that often have a check first (self-contained). */
export function linksOf(most) {
  const found = new Set(), often = /log-?in|sign-?(?:in|up)|register|join|submit|contact/i, bare = (name) => name.replace(/^www\./, '');
  const files = /\.(?:png|jpe?g|gif|svg|webp|avif|ico|pdf|zip|gz|dmg|exe|css|js|json|xml|rss|txt|md|csv|mp[34]|webm|mov|docx?|xlsx?|pptx?)$/i;
  for (const { protocol, hostname, origin, pathname } of document.querySelectorAll('a[href]')) {
    if (!/^https?:$/.test(protocol) || bare(hostname) !== bare(location.hostname)) continue;
    if (!files.test(pathname) && !/(?:log|sign)-?out/i.test(pathname)) found.add(origin + pathname);
  }
  return [...found].sort((a, b) => often.test(b) - often.test(a)).slice(0, most);
}

/**
 * Whether a frame's facts (`probeFrame` in index.js) show a puzzle that no code from the owner's browser answers. A carousel
 * has buttons too, so a slider counts only where the page says to slide.
 */
export function hasPuzzle({ widgets = [], images = [], inputs = [], phrases = [], geetest = {}, slider, pressHold }) {
  const coded = /^(recaptcha|hcaptcha|turnstile|friendly|altcha|cap)$/;   // the owner's to tick, or done by themselves
  return Boolean(pressHold || geetest.panel || (images.length && inputs.length) || (slider && phrases.some((words) => /^(slide|drag)/.test(words)))
    || widgets.some(({ kind, visible }) => visible && !coded.test(kind)));
}

// For a script of OMA's own that a page loads from a check's address.
const SERVED = { 'access-control-allow-origin': '*', 'cross-origin-resource-policy': 'cross-origin', 'cache-control': 'no-store' };

/** `probe` reads a frame's facts. */
export function createHandovers({ log, probe, now = Date.now, makeId = () => crypto.randomUUID().replace(/-/g, '') }) {
  const saved = new Map();          // handover id -> what it needs to come back
  const guarded = new WeakSet();    // pages whose check scripts are replaced
  const uploads = new WeakMap();    // page -> the files the agent gave it, in order
  const missed = new WeakMap();     // page -> how often it had no check to tick when it was asked for one
  const hopeless = new Map();       // role and address -> when no check to tick came up there

  const fail = (status, message) => Object.assign(new Error(message), { statusCode: status });

  function tidy() {
    for (const [id, item] of saved) if (now() - item.since > KEEP_MS) saved.delete(id);
    for (const [place, at] of hopeless) if (now() - at > HOPELESS_MS) hopeless.delete(place);
    while (saved.size > KEEP_MOST) saved.delete(saved.keys().next().value);
  }

  function uploaded(page, paths) {
    if (page) uploads.set(page, [...(uploads.get(page) ?? []), ...paths].slice(-20));
  }

  const isCheck = (url) => checkOf(url.href ?? url) !== null;
  const replace = (route) => {
    const address = route.request().url();
    return route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8', headers: SERVED,
      body: `(${standIn.toString()})(${JSON.stringify(checkOf(address))}, ${JSON.stringify(address)});` });
  };

  async function guard(page) {
    if (guarded.has(page)) return;
    await page.route(isCheck, replace);
    guarded.add(page);
  }

  async function unguard(page) {
    if (!guarded.has(page)) return;
    guarded.delete(page);
    await page.unroute(isCheck, replace).catch(() => {});
  }

  /** Every check the page asked the stand-ins for, in whichever frame its form is. */
  async function asked(page) {
    const found = [];
    for (const frame of page.frames()) {
      if (frame.isDetached()) continue;
      const here = await frame.evaluate(readChecks).catch(() => null);
      for (const check of here?.checks ?? []) found.push({ frame, ...check });
    }
    return found;
  }

  const settle = (page, ms) => page.waitForTimeout(ms);

  async function until(page, ms, test) {
    const end = now() + ms;
    for (;;) {
      const found = await test();
      if (found || now() >= end) return found;
      await settle(page, 250);
    }
  }

  /** The page as the site sends it, with its own checks. */
  async function letGo(page, url) {
    await unguard(page);
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
  }

  /** Open the page with the stand-ins in place, up to the moment it has asked for its check; false when it asks for none yet. */
  async function open(page, url, wants) {
    const wall = () => page.mainFrame().evaluate(isWall).catch(() => false);
    await guard(page);
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    // A score is there at once and a box can take seconds, so without a word on which of them the box is waited for.
    await until(page, ASK_TIMEOUT_MS, async () => chosen(await asked(page), { ...wants, score: !!wants.score }) ?? await wall());
    if (await wall()) {
      await letGo(page, url);
      throw fail(409, 'Cloudflare now checks this whole page before it shows the form. A code can\'t pass that check, only a browser can');
    }
    if (!chosen(await asked(page), { kind: wants.kind, score: wants.score })) return false;
    await settle(page, 600);
    return true;
  }

  async function forms(page) {
    const found = [];
    for (const frame of page.frames()) {
      if (frame.isDetached() || (frame !== page.mainFrame() && checkOf(frame.url()))) continue;
      const form = await frame.evaluate(fieldsOf).catch(() => null);
      if (form && (form.fields.length || frame === page.mainFrame())) found.push({ address: frame.url(), main: frame === page.mainFrame(), form });
    }
    return found;
  }

  const frameFor = (page, item) => (item.main ? page.mainFrame()
    : page.frames().find((frame) => frame.url() === item.address) ?? page.frames().find((frame) => frame.url().split(/[?#]/)[0] === item.address.split(/[?#]/)[0]));

  async function put(page, frame, field, files, again) {
    const element = (await frame.evaluateHandle(fieldsOf, { key: field.key, nth: field.nth })).asElement();
    if (!element) return;
    const options = { timeout: FIELD_TIMEOUT_MS };
    if (field.sort === 'text' || field.sort === 'rich') await element.fill(field.value, options);
    else if (field.sort === 'select') await element.selectOption(field.value, options);
    // The page's own click, not the mouse: it also sets the real box a styled one hides, and a busy browser can't miss it.
    else if ((field.sort === 'choice' || field.sort === 'toggle') && !again) await element.evaluate((el) => el.click());
    else if (field.sort === 'choice') await element.setChecked(field.value, { ...options, force: true });
    else if (field.sort === 'toggle') await element.click(options);
    else if (field.sort === 'file') {
      const paths = field.value.map((wanted) => files.find((path) => name(path) === wanted)).filter(Boolean);
      if (paths.length === field.value.length) await element.setInputFiles(paths, { timeout: 15000 });
    } else if (field.sort === 'list') {
      await element.click(options);
      await frame.getByRole('option', { name: field.value, exact: true }).first().click(options);
    }
  }

  /** Put the saved values back, and say what could not be. A page can add fields as others are filled, so it goes round twice. */
  async function refill(page, wanted, files) {
    for (let round = 0; round < 2; round += 1) {
      const present = await forms(page);
      let left = 0;
      for (const item of wanted) {
        const frame = frameFor(page, item);
        const own = present.find((other) => (item.main ? other.main : other.address === item.address));
        if (!frame) continue;
        const at = new Map((own?.form.fields ?? []).map((field) => [`${field.key}#${field.nth}`, field.value]));
        for (const field of item.form.fields) {
          if (same(at.get(`${field.key}#${field.nth}`), field.value)) continue;
          // An unticked radio is set by ticking its neighbour.
          if (field.value === false && (field.sort === 'toggle' || /\|radio\|/.test(field.key))) continue;
          left += 1;
          await put(page, frame, field, files, round > 0).catch((error) => log('info', 'oma-captcha: a field was not put back', { sort: field.sort, error: String(error.message).split('\n')[0] }));
        }
      }
      if (!left) break;
      await settle(page, 400);
    }
    const present = await forms(page);
    return [...new Set(wanted.flatMap((item) => {
      const own = present.find((other) => (item.main ? other.main : other.address === item.address));
      return missingFrom(item.form, own?.form ?? { fields: [], hidden: [] }, item.main ? files : []);
    }))];
  }

  async function button(page, words) {
    for (const frame of page.frames()) {
      if (frame.isDetached() || checkOf(frame.url())) continue;
      const element = (await frame.evaluateHandle(findButton, words).catch(() => null))?.asElement();
      if (element) return { element, text: await element.evaluate((el) => String(el.innerText || el.value || '').replace(/\s+/g, ' ').trim().slice(0, 80)),
        off: await element.evaluate((el) => el.disabled || el.getAttribute('aria-disabled') === 'true') };
    }
    return null;
  }

  function view(item, extra = {}) {
    return { id: item.id, kind: item.kind, url: item.url, at: item.at, sitekey: item.sitekey, action: item.action, cdata: item.cdata,
      invisible: item.invisible, enterprise: item.enterprise, score: item.score, submit: item.submit, missing: item.missing, ...extra };
  }

  /** The address of a check in another site's frame, such as a form service's: its site key works only there. */
  function frameOf(page, frame) {
    let own = frame;
    while (own !== page.mainFrame() && !/^https?:/i.test(own.url())) own = own.parentFrame() ?? page.mainFrame();
    return new URL(own.url()).hostname === new URL(page.url()).hostname ? '' : own.url().split('#')[0];
  }

  /** A check that only scores, as the page names it once its form is sent. Nothing leaves this page any more: it is closed next. */
  async function asSent(page, press, check) {
    await page.route('**/*', (route) => (/^(script|stylesheet|image|font|media)$/.test(route.request().resourceType()) ? route.fallback() : route.abort('aborted')));
    await press.element.click({ timeout: 8000 }).catch(() => {});
    await settle(page, NAMED_TIMEOUT_MS);
    return chosen(await asked(page), check) ?? check;
  }

  async function prepare({ page, userId, submit = '', kind = '' }) {
    tidy();
    const again = guarded.has(page);
    const url = page.url();
    if (!/^https?:/i.test(url)) throw fail(409, 'open the page with the check first');
    if (kind && !SCRIPTS[kind]) throw fail(422, `a person's code is for ${Object.keys(SCRIPTS).join(', ')}`);
    const form = await forms(page);
    const files = uploads.get(page) ?? [];
    const place = `${userId} ${url.split('#')[0]}`;
    let missing = [];
    if (!again) {
      // Another kind of check is left alone, with the form as it is: a person then works in the page itself.
      const here = await Promise.all(page.frames().filter((frame) => !frame.isDetached()).map((frame) => frame.evaluate(hasCheck).catch(() => false)));
      if (!here.some(Boolean) || now() - (hopeless.get(place) ?? -Infinity) < HOPELESS_MS) throw fail(404, 'this page has no Turnstile, reCAPTCHA or hCaptcha that a person could tick');
      await open(page, url, { kind });
      missing = await refill(page, form, files);
    }
    let check = chosen(await asked(page), { kind });
    // Many sites score every page. Where another puzzle shows, such as letters in a picture, that one stops the form.
    const other = check?.score && (await Promise.all(page.frames().map((frame) => probe(frame).then(hasPuzzle).catch(() => false)))).some(Boolean);
    if (!check || other) {
      // Some pages show their check only after a step: in a window that a button opens (index.dodopayments.com), or on the
      // form's next page. The agent takes that step again with the stand-in in place.
      const times = (missed.get(page) ?? 0) + 1;
      missed.set(page, times);
      if (!other && times < MISSES) return { later: true, missing };
      missed.delete(page);
      hopeless.set(place, now());
      await letGo(page, url);
      throw fail(410, 'no Turnstile, reCAPTCHA or hCaptcha that a person could tick came up on this page');
    }
    missed.delete(page);
    const pressed = await button(page, submit), at = frameOf(page, check.frame);
    // A page the agent filled in by hand after the reload can't be trusted to come back by itself.
    const closes = !again && !missing.length;
    if (check.score && closes && pressed && !pressed.off) check = await asSent(page, pressed, check);
    const item = { id: makeId(), userId, url, at, since: now(), kind: check.kind, sitekey: check.sitekey, action: check.action, cdata: check.cdata,
      invisible: check.invisible, enterprise: check.enterprise, score: !!check.score, submit: submit || pressed?.text || '', form, files, missing, closes };
    saved.set(item.id, item);
    log('info', 'oma-captcha: a check waits for the owner', { kind: item.kind, closes: item.closes, missing: missing.length });
    return view(item, { closes: item.closes, button: pressed?.text ?? '' });
  }

  function known(id, userId) {
    tidy();
    const item = saved.get(String(id));
    if (!item || item.userId !== userId) throw fail(404, 'this check is not kept any more');
    return item;
  }

  async function restore({ page, userId, id }) {
    const item = known(id, userId);
    if (!item.closes) throw fail(409, 'this page has to be filled in again by hand');
    if (!await open(page, item.url, item)) throw fail(409, 'the page asks for no check now');
    const missing = await refill(page, item.form, item.files);
    if (missing.length) throw fail(409, `the page did not take these again: ${missing.join(', ').slice(0, 200)}`);
    return view(item, { ready: true });
  }

  /**
   * The `pages` of its site on which the owner can pass this check, the best one first, for whoever opens them in this tab: on
   * each of them it came up when OMA had it come up there itself. `box`: the first is the one at `url`, and shows its box by
   * itself. `silent`: the check works there but never shows a box, so there is nothing to tick. In `unsure` are those that OMA
   * couldn't tell of, because the site kept this browser out or something was too slow. That says nothing about the owner's
   * browser, so only without `pages` and `unsure` the check really comes up nowhere.
   */
  async function look({ page, url, check }) {
    const kind = check?.kind;
    if (!/^https?:/i.test(String(url)) || !LIBRARY[kind]) throw fail(422, 'give the address of the page and its check');
    const library = `${check.enterprise && kind === 'recaptcha' ? ENTERPRISE : LIBRARY[kind]}?render=${check.score ? encodeURIComponent(check.sitekey) : 'explicit'}`;
    // It comes from the check's own address, so a page that keeps that script out keeps this one out as well.
    const ours = `${library}&oma-look=1`;
    await page.route((address) => (address.href ?? address) === ours, (route) => route.fulfill({ status: 200,
      contentType: 'text/javascript; charset=utf-8', headers: SERVED, body: `(${bringUp})(${JSON.stringify(check)}, ${JSON.stringify(library)});` }));
    const site = (address) => new URL(address).hostname.replace(/^www\./, ''), bare = (address) => address.split('#')[0];
    const end = now() + LOOK_MS, seen = new Set(), links = [];
    const found = { yes: [], elsewhere: [], no: [], unsure: [] };
    let box = false, shows = false;

    const ask = () => page.evaluate(askForBox, { script: ours, needs: NEEDS[kind] }).catch(() => null);  // it can load once more as it starts

    /** This very check on the page, as OMA has it come up (`ours`) and as the site does: `box` when it shows one, else `there`. */
    async function widgets() {
      const here = { ours: '', theirs: '' };
      for (const frame of page.frames()) {
        if (!FRAMES[kind].test(frame.url()) || !frame.url().includes(check.sitekey)) continue;
        const el = await frame.frameElement().catch(() => null), mine = await el?.evaluate(isOurs).catch(() => undefined);
        if (mine === undefined) continue;                                     // gone meanwhile
        const size = BOXES[kind].test(frame.url()) ? await el.boundingBox().catch(() => null) : null, whose = mine ? 'ours' : 'theirs';
        here[whose] = size?.width >= 100 && size.height >= 50 ? 'box' : here[whose] || 'there';  // a compact one is 150 wide
      }
      return here;
    }
    const shown = ({ ours, theirs }) => ours === 'box' || theirs === 'box';
    async function refused() {
      for (const frame of page.frames()) {
        if (FRAMES[kind].test(frame.url()) && frame.url().includes(check.sitekey) && await frame.evaluate(isRefused).catch(() => false)) return true;
      }
      return false;
    }

    async function comesUp(address) {
      const opened = await page.goto(`${bare(address)}#oma=look`, { waitUntil: 'domcontentloaded', timeout: OPEN_TIMEOUT_MS }).catch(() => null);
      const status = opened?.status() ?? 0;
      if (!opened || status === 403 || status === 429 || status >= 500 || await page.evaluate(isWall).catch(() => false)) return 'unsure';
      // A site key works only on its own site, and a site can send a visitor to another one, such as its sign-in.
      if (status >= 400 || site(page.url()) !== site(url)) return 'no';
      let failures = 0;
      const came = await until(page, BOX_TIMEOUT_MS, async () => {
        const { said, barred } = await ask() ?? {};
        const drawn = said === 'drawn' && page.frames().some((frame) => FRAMES[kind].test(frame.url()));
        if (said === 'passed' || drawn || (await widgets()).theirs) return 'yes';
        if (said === 'no' || barred) return 'no';
        // Word that the page forbids it can come a moment after the script failed.
        return said === 'failed' && (failures += 1) > 2 ? 'unsure' : '';
      }) || 'unsure';
      if (came !== 'yes') return came;
      await settle(page, 1500);                                               // an app puts its own address back a little later
      if (!check.score) shows = await until(page, SHOW_TIMEOUT_MS, async () => shown(await widgets())) || shows;
      const { theirs } = await widgets();
      if (address === url) box = theirs === 'box';
      const { said, kept } = await ask() ?? {};
      // A key that doesn't belong here gets its box drawn first, and the check says so a moment later.
      if ((theirs !== 'box' && (said === 'no' || !kept)) || await refused()) return 'no';
      // The site shows them another page there, such as its sign-in: one that asks for nothing is easier.
      return new URL(page.url()).pathname === new URL(address).pathname ? 'yes' : 'elsewhere';
    }

    async function tryOut(address, enough) {
      if (seen.has(bare(address)) || found.yes.length >= enough) return;
      seen.add(bare(address));
      if (now() > end) return void found.unsure.push(address);                // no time for it says nothing about the page
      found[await comesUp(address)].push(address);
      links.push(...await page.evaluate(linksOf, LINKS_MOST).catch(() => []));
    }
    for (const address of [url, ...PLAIN.map((path) => new URL(path, url).href)]) await tryOut(address, 2);
    // Some sites let a check in only where they use it, such as their contact page.
    if (!found.elsewhere.length) for (const address of links.slice()) await tryOut(address, 1);
    const pages = [...found.yes, ...found.elsewhere].slice(0, 2);
    return { pages, box: box && pages[0] === url, silent: pages.length > 0 && !shows, unsure: found.unsure.slice(0, UNSURE_MOST) };
  }

  /** What the page says now, for the agent that carries on from it. */
  async function outcome(page) {
    const text = await page.evaluate((most) => (document.body?.innerText ?? '').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim().slice(0, most), TEXT_MAX).catch(() => '');
    return { url: page.url(), title: await page.title().catch(() => ''), text };
  }

  /** What the page asks its site from now on: `pending` while an answer is due. Pictures, fonts and beacons don't count. */
  function requestsOf(page) {
    const open = new Set();
    const watch = { request: (request) => { if (/^(document|xhr|fetch)$/.test(request.resourceType())) open.add(request); },
      requestfinished: (request) => open.delete(request), requestfailed: (request) => open.delete(request) };
    for (const [event, seen] of Object.entries(watch)) page.on(event, seen);
    return { pending: () => open.size > 0, stop: () => { for (const [event, seen] of Object.entries(watch)) page.off(event, seen); } };
  }

  /** The page once its site answered and its words stay the same for a moment: a "Sending..." is not the answer yet. */
  async function steady(page, pending) {
    const end = now() + STEADY_TIMEOUT_MS;
    let last = await outcome(page), since = now();
    for (let busy = pending(); now() < end && (busy || now() - since < 1800); busy = pending()) {
      await settle(page, 300);
      const next = await outcome(page);
      if (busy || next.text !== last.text || next.url !== last.url) since = now();
      last = next;
    }
    return last;
  }

  async function finish(request) {
    const requests = requestsOf(request.page);
    try { return await sendWith(request, requests.pending); } finally { requests.stop(); }
  }

  async function sendWith({ page, userId, id, code, send = true }, pending) {
    const item = known(id, userId);
    if (typeof code !== 'string' || code.length < 20 || code.length > 8192 || !/^[\w.\-+/=|:]+$/.test(code)) throw fail(422, 'that is not a check code');
    if (!guarded.has(page)) throw fail(409, 'this page is not waiting for a code');
    const start = page.url();
    let check = await until(page, ASK_TIMEOUT_MS, async () => chosen(await asked(page), item));
    let press = await button(page, item.submit), pressed = false, before = await outcome(page);
    // A check that runs on demand (the invisible kinds) is asked for by the press itself: the page then waits for the code.
    if (check && !check.asked && send && press) {
      const theirs = async () => { const found = chosen(await asked(page), item); return found?.asked ? found : null; };
      await press.element.click({ timeout: 8000 });
      check = await until(page, 8000, theirs);
      pressed = true;
      if (!check) {
        const went = await until(page, RESULT_TIMEOUT_MS, async () => (check = await theirs()) || page.url() !== start || words(await outcome(page)) !== words(before));
        // Not a 4xx: the form can have gone out all the same, and those say that nothing did.
        if (!went) throw fail(504, `OMA pressed the ${item.submit || 'send'} button, and nothing on the page changed`);
        // The press can send the form without asking for the check. It went out then, whatever the site makes of it.
        if (!check) return sent(page, item, pending);
      }
    }
    if (!check) throw fail(409, 'the page asks for no check now');
    const again = async () => (await asked(page)).find((other) => other.kind === check.kind && other.n === check.n);
    const offBefore = press?.off ?? false;
    before = await outcome(page);
    await check.frame.evaluate(({ slot, text }) => document.documentElement.setAttribute(slot, text),
      { slot: `data-oma-code-${check.kind}`, text: JSON.stringify({ n: check.n, code }) });
    // Some pages take the code and put the widget away, or back as it was, at once.
    const taken = !!await until(page, 3000, async () => { const own = await again(); return own ? own.given || own.gone || own.resets > check.resets : page.url() !== start; });
    if (!send) {
      const after = await button(page, item.submit);
      return { ...view(item), taken, sent: false, button: after ? { text: after.text, off_before: offBefore, off_after: after.off } : null };
    }
    if (press && !pressed) {
      press = await until(page, 6000, async () => { const found = await button(page, item.submit); return found && !found.off ? found : null; });
      // A check in a window of its own can send the form as the code comes. The form's button is then gone, not off.
      const wentOn = !press && !await button(page, item.submit) && (page.url() !== start || words(await outcome(page)) !== words(before));
      if (!press && !wentOn) throw fail(409, `the page took the code, but its ${item.submit || 'send'} button stays off`);
      if (press) {
        before = await outcome(page);            // read here: the stand-in's own box changes its words as the code comes
        await press.element.click({ timeout: 8000 });
      }
      pressed = true;
    }
    // Some pages send their form as the code comes. One without such a button that stayed where it was has sent nothing.
    if (!pressed && page.url() === start) {
      return { ...view(item), taken, sent: false, page: await steady(page, pending), next: `The page has the code, but no ${item.submit ? `"${item.submit}"` : 'send'} `
        + "button was found on it. Press the form's own button in this tab now: the code is good for a few minutes only." };
    }
    // Sent. The page answers with another address, other words, or by asking for the check again.
    await until(page, RESULT_TIMEOUT_MS, async () => page.url() !== start || (await again())?.resets > check.resets
      || (await outcome(page)).text !== before.text);
    // Some pages put their check back as soon as its code is used, also when all goes well (auth.webcatalog.io). The site
    // asks again when the check is on show once more, or when the page says what it said before.
    return sent(page, item, pending, { taken, asksAgain: async (after) => {
      const last = await again();
      return last?.resets > check.resets && after.url === start && (last.shown || words(after) === words(before));
    } });
  }

  /** The form is out: what the page says now, and what it wants filled in next. */
  async function sent(page, item, pending, { taken = false, asksAgain = async () => false } = {}) {
    await page.waitForLoadState('domcontentloaded', { timeout: 8000 }).catch(() => {});
    const after = await steady(page, pending), refused = await asksAgain(after);
    // Such as a code the site just emailed. Often only this page takes it, and a new one starts over.
    const next = (await forms(page)).flatMap((frame) => frame.form.fields)
      .filter((field) => (field.sort === 'text' || field.sort === 'rich') && field.value === '').map((field) => field.label);
    saved.delete(item.id);
    await unguard(page);
    return { ...view(item), taken, sent: true, asked_again: refused, fields: [...new Set(next)].slice(0, 8), page: after };
  }

  return { prepare, restore, finish, look, uploaded, asked, waits: (page) => guarded.has(page), drop: (id) => saved.delete(String(id)), size: () => saved.size };
}
