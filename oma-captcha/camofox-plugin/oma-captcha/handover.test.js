import assert from 'node:assert/strict';
import { test } from 'node:test';

import { checkOf, chosen, createHandovers, fieldsOf, findButton, hasCheck, isWall, letsIn, missingFrom, readChecks, standIn } from './handover.js';

test("only the checks' own scripts are replaced", () => {
  assert.equal(checkOf('https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=ready'), 'turnstile');
  assert.equal(checkOf('https://challenges.cloudflare.com/turnstile/v0/g/2bf5a6f0a1e2/api.js'), 'turnstile');
  assert.equal(checkOf('https://www.google.com/recaptcha/api.js'), 'recaptcha');
  assert.equal(checkOf('https://www.recaptcha.net/recaptcha/enterprise.js?render=6Lc'), 'recaptcha');
  assert.equal(checkOf('https://js.hcaptcha.com/1/api.js?onload=x'), 'hcaptcha');
  for (const other of ['https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/g/orchestrate/chl_page/v1', 'https://example.com/turnstile/v0/api.js',
    'https://www.gstatic.com/recaptcha/releases/x/recaptcha__en.js']) assert.equal(checkOf(other), null);
});

test('what runs in the page is self-contained', () => {
  for (const fn of [standIn, readChecks, fieldsOf, findButton, isWall, hasCheck, letsIn]) {
    assert.doesNotMatch(fn.toString(), /\bimport\b|\brequire\(/);
    assert.doesNotThrow(() => new Function(`return (${fn})`));
  }
});

const check = (more) => ({ kind: 'recaptcha', n: 0, sitekey: 'a', asked: true, given: false, gone: false, score: false, shown: true, typed: 0, ...more });

test('the code goes to the check of the form that was filled in', () => {
  // springwise.com holds the same check twice, the second in a closed dialog; startupsoflondon.com adds Google's score.
  assert.equal(chosen([check(), check({ n: 1, shown: false })]).n, 0);
  assert.equal(chosen([check({ n: 0 }), check({ n: 1, score: true })]).n, 0);
  // A newsletter form with a check of another kind, or of the same one.
  const newsletter = check({ kind: 'turnstile', n: 0 }), form = check({ n: 0, typed: 4 });
  assert.equal(chosen([newsletter, form]), form);
  assert.equal(chosen([newsletter, form], { kind: 'turnstile' }), newsletter);
  // The page drew its widget again after a code: the new one is the one that waits.
  assert.equal(chosen([check({ given: true }), check({ n: 1 })]).n, 1);
  assert.equal(chosen([check({ gone: true })]), null);
  // A check that only scores comes last: it is used where nothing can be ticked.
  const score = check({ score: true, n: 3 }), hidden = check({ n: 1, shown: false, asked: false });
  assert.deepEqual([chosen([score, hidden]), chosen([score]), chosen([score], { score: false })], [hidden, score, null]);
});

const field = (label, value, more = {}) => ({ key: `text|INPUT|text|${label}|||`, nth: 0, sort: 'text', label, value, ...more });

test('a page that did not take everything again says what is missing', () => {
  const saved = { fields: [field('Name', 'Adlume'), field('Fax', ''), field('Terms', true, { sort: 'choice' }), field('Logo', ['logo.png'], { sort: 'file' })],
    hidden: [{ name: 'category', filled: true }, { name: 'csrf', filled: true }] };
  const hidden = [{ name: 'category', filled: true }, { name: 'csrf', filled: true }];
  assert.deepEqual(missingFrom(saved, { fields: saved.fields, hidden }, ['/up/logo.png']), []);
  assert.deepEqual(missingFrom(saved, { fields: [field('Name', '')], hidden: [{ name: 'category', filled: false }] }), ['Name', 'Terms', 'Logo', 'category']);
  // A field that was empty and is not there now is no loss; a file the page took and cleared again may be.
  assert.deepEqual(missingFrom({ fields: [field('Fax', '')], hidden: [] }, { fields: [], hidden: [] }, ['/up/deck.pdf']), ['file deck.pdf']);
});

// The stand-in's box is part of the page's text, and changes as the code comes.
const [boxWaits, boxDone] = [/textContent = '(The owner ticks[^']+)'/, /textContent = '(The check is done[^']*)'/].map((said) => standIn.toString().match(said)[1]);

/**
 * A page whose frames answer the functions sent into them. `checks` is what the stand-ins were asked for, `button` the
 * form's own one ({ text, off }; off: 'always' stays off with the code too), and `answers` what the page shows at each look
 * after it was pressed. `script`: the page brings the check's script, whatever it asks for. `asks`: the empty fields it then
 * shows. `busy`: at how many looks its request is still out. `coded` and `pressed` run as the code comes and at the press.
 * `sends`: where the site sends whoever opens an address, and `lets`: whether the page there lets a check in.
 */
function fakePage({ checks = [], wall = false, button = null, answers = [], script = false, asks = [], busy = 0, coded, pressed,
  sends = (address) => address, lets = () => true } = {}) {
  const seen = {}, request = { resourceType: () => 'xhr' };
  const tell = (event) => { for (const listener of seen[event] ?? []) listener(request); };
  const frame = { isDetached: () => false, url: () => 'https://tools.example/submit', given: [],
    evaluate: async (fn, arg) => {
      if (fn === readChecks) return { kinds: [], checks: checks.map((own) => ({ ...own })) };
      if (fn === fieldsOf) return { fields: page.presses ? asks.map((label) => field(label, '')) : [], hidden: [] };
      if (fn === isWall) return wall;
      if (fn === hasCheck) return script || wall || checks.length > 0;
      if (arg?.slot) { frame.given.push(arg); checks[0].given = true; coded?.(page); }
      return undefined;
    },
    evaluateHandle: async (fn) => ({ asElement: () => (fn === findButton && page.button ? element : null) }) };
  const element = { click: async () => { page.presses += 1; pressed?.(page); if (busy) tell('request'); },
    evaluate: async (fn) => (/disabled/.test(fn.toString()) ? button.off === 'always' || (button.off && !checks[0].given) : button.text) };
  const text = () => {
    if (page.presses && page.looks === busy) tell('requestfinished');
    return `${checks[0]?.given ? boxDone : boxWaits} ${page.says} ${page.presses ? answers[Math.min(page.looks++, answers.length - 1)] : ''}`.trim();
  };
  let at = 'https://tools.example/submit';
  const page = { frames: () => [frame], mainFrame: () => frame, url: () => at, routes: 0, visits: 0, presses: 0, looks: 0, held: [],
    button, says: '', on: (event, listener) => { (seen[event] ??= new Set()).add(listener); }, off: (event, listener) => { seen[event].delete(listener); },
    heard: () => Object.values(seen).reduce((sum, listeners) => sum + listeners.size, 0), waitForLoadState: async () => {},
    route: async (what, handler) => { page.routes += 1; page.held.push({ what, handler }); }, unroute: async () => { page.routes -= 1; },
    goto: async (address) => { page.visits += 1; at = sends(address); },
    waitForTimeout: async () => {}, evaluate: async (fn) => (fn === letsIn ? lets(at) : text()), title: async () => 'Submit' };
  return Object.assign(page, { frame });
}

/** `facts`: what the solver's probe finds in every frame. */
const desk = (facts = {}) => { let time = 0; return createHandovers({ log: () => {}, probe: async () => facts, now: () => { time += 500; return time; }, makeId: () => 'h1' }); };
const code = `0.${'x'.repeat(300)}`;

test('a code reaches the check it is for, once, and only from the role whose page it is', async () => {
  const handovers = desk(), page = fakePage({ checks: [check({ kind: 'turnstile', n: 2, sitekey: '0x4' })] });
  const ready = await handovers.prepare({ page, userId: 'publisher' });
  assert.deepEqual([ready.kind, ready.sitekey, ready.closes, ready.missing], ['turnstile', '0x4', true, []]);
  await assert.rejects(handovers.finish({ page, userId: 'researcher', id: 'h1', code }), { statusCode: 404 });
  for (const bad of ['short', '<script>alert(1)</script>'.repeat(3), 'x'.repeat(9000), 7]) {
    await assert.rejects(handovers.finish({ page, userId: 'publisher', id: 'h1', code: bad }), { statusCode: 422 });
  }
  const done = await handovers.finish({ page, userId: 'publisher', id: 'h1', code, send: false });
  assert.deepEqual([done.taken, done.sent], [true, false]);
  assert.deepEqual(page.frame.given, [{ slot: 'data-oma-code-turnstile', text: JSON.stringify({ n: 2, code }) }]);
  assert.ok(!JSON.stringify(done).includes(code));
});

test("Cloudflare's page in front of the whole site is no check a code can pass", async () => {
  // geekwire.com, 29 December: after some visits the site answered with "Just a moment...", which has a widget of its own.
  const page = fakePage({ checks: [check({ kind: 'turnstile' })], wall: true });
  await assert.rejects(desk().prepare({ page, userId: 'publisher' }), (error) => error.statusCode === 409 && /whole page/.test(error.message));
  assert.equal(page.routes, 0);                 // the stand-in is gone again, and the page was opened as it is
  assert.equal(page.visits, 2);
});

const wanted = { kind: 'turnstile', sitekey: '0x4' }, form = 'https://tools.example/submit';
const look = async (more) => {
  const handovers = desk(), page = fakePage(more), seen = await handovers.look({ page, url: form, ...wanted });
  assert.equal(handovers.size(), 0, 'nothing is kept');
  return seen;
};

test('a visitor finds the check only on a page that has this very one', async () => {
  assert.deepEqual(await look({ checks: [check(wanted)] }), { there: true, shown: true, plain: 'https://tools.example/robots.txt' });
  // It is there without a box to see: one that runs by itself, one in a closed window, and a score.
  for (const other of [{ invisible: true }, { shown: false }, { score: true }]) {
    const { there, shown } = await look({ checks: [check({ ...wanted, ...other })] });
    assert.deepEqual([there, shown], [true, false], JSON.stringify(other));
  }
  // Nothing at all, and the sign-in's own check.
  for (const other of [[], [check({ ...wanted, sitekey: '0x9' })], [check({ ...wanted, kind: 'hcaptcha' })]]) assert.equal((await look({ checks: other })).there, false);
  // The site sends them to another one, whose page has the same check: the owner's code is good only on its own.
  assert.equal((await look({ checks: [check(wanted)], sends: () => 'https://id.example/login' })).there, false);
  assert.equal((await look({ checks: [check(wanted)], sends: (address) => address.replace('//', '//www.') })).there, true);
  await assert.rejects(desk().look({ page: fakePage(), url: 'file:///etc/passwd', ...wanted }), { statusCode: 422 });
});

test('the plain page is one that lets the check in', async () => {
  // pypi.org's robots.txt forbids every script, so its box never came up there.
  const front = 'https://tools.example/';
  assert.equal((await look({ lets: (address) => address === front })).plain, front);
  assert.equal((await look({ sends: (address) => (address.endsWith('.txt') ? 'https://help.example/' : address) })).plain, front);
  assert.equal((await look({ lets: () => false })).plain, '');
});

test('a page with nothing to tick is left as it was', async () => {
  const other = fakePage();                     // a text CAPTCHA, say: loading the page again would empty its form
  await assert.rejects(desk().prepare({ page: other, userId: 'publisher' }), { statusCode: 404 });
  assert.deepEqual([other.visits, other.routes], [0, 0]);
});

test('a check that only scores is asked for as the form is sent, and nothing leaves the page while OMA finds out what for', async () => {
  // ebool.com and localmote.com, 29 December: reCAPTCHA v3 has no box. Pages name what they ask for (its action) at the press.
  const widget = check({ sitekey: '6Lc', score: true, shown: false, asked: false, action: '' });
  const names = () => { widget.asked = true; widget.action = 'submit_startup'; };
  const handovers = desk(), page = fakePage({ checks: [widget], button: { text: 'Submit', off: false }, answers: ['Thanks.'], pressed: names });
  const ready = await handovers.prepare({ page, userId: 'publisher' });
  assert.deepEqual([ready.kind, ready.score, ready.action, ready.closes, page.presses], ['recaptcha', true, 'submit_startup', true, 1]);
  const hold = page.held.at(-1).handler;
  const meets = (type) => { let did = ''; hold({ request: () => ({ resourceType: () => type }), abort: () => { did = 'stopped'; }, fallback: () => { did = 'let on'; } }); return did; };
  assert.deepEqual(['document', 'xhr', 'fetch', 'ping', 'script', 'image'].map(meets), ['stopped', 'stopped', 'stopped', 'stopped', 'let on', 'let on']);
  // Back in a new tab, the page waits for the press again.
  Object.assign(widget, { asked: false, action: '' });
  await handovers.restore({ page, userId: 'publisher', id: 'h1' });
  const done = await handovers.finish({ page, userId: 'publisher', id: 'h1', code });
  assert.deepEqual([done.taken, done.sent, page.presses, page.frame.given.length], [true, true, 2, 1]);
});

test('a score beside another puzzle is not what stops the form', async () => {
  // Many sites score every page. With letters in a picture there too, a person has to read those in OMA's own page.
  const page = (more = { score: true, shown: false, asked: false }) => fakePage({ checks: [check(more)], button: { text: 'Submit', off: false } });
  const letters = { images: [{ hint: 'captcha.php' }], inputs: [{ name: 'code' }] };
  for (const facts of [letters, { pressHold: true }, { geetest: { panel: true } }, { slider: true, phrases: ['slide to'] }, { widgets: [{ kind: 'yandex', visible: true }] }]) {
    const handovers = desk(facts), left = page();
    await assert.rejects(handovers.prepare({ page: left, userId: 'publisher' }), { statusCode: 410 }, JSON.stringify(facts));
    assert.deepEqual([left.presses, left.routes, handovers.size()], [0, 0, 0]);
    await assert.rejects(handovers.prepare({ page: left, userId: 'publisher' }), { statusCode: 404 });
  }
  // A carousel has buttons too, a badge is no picture to read, and some checks work by themselves.
  const others = [{ kind: 'altcha', visible: true }, { kind: 'recaptcha', visible: true }, { kind: 'yandex', visible: false }];
  for (const facts of [{}, { slider: true }, { images: letters.images }, { widgets: others }]) {
    assert.equal((await desk(facts).prepare({ page: page(), userId: 'publisher' })).score, true, JSON.stringify(facts));
  }
  assert.equal((await desk(letters).prepare({ page: page({}), userId: 'publisher' })).score, false, 'a box is still theirs to tick');
});

test('a press that sends the form without asking for its check counts as sent', async () => {
  // A site can have a score on every page and not use it for this form. Asked again, the form would go out twice.
  const widget = check({ score: true, shown: false, asked: false });
  const page = fakePage({ checks: [widget], button: { text: 'Submit', off: false }, answers: ['Thanks, we have it.'] });
  const handovers = desk();
  await handovers.prepare({ page, userId: 'publisher' });
  page.presses = 0;
  const done = await handovers.finish({ page, userId: 'publisher', id: 'h1', code });
  assert.deepEqual([done.sent, done.taken, done.asked_again, page.presses], [true, false, false, 1]);
  assert.match(done.page.text, /Thanks, we have it\.$/);
});

test('a form whose button was pressed is never called unsent', async () => {
  // Any 4xx tells OMA that nothing went out: the form is then filled in and sent once more.
  const pressed = async (answers, widget = check({ kind: 'turnstile', shown: false, asked: false })) => {
    const handovers = desk(), page = fakePage({ checks: [widget], button: { text: 'Submit', off: false }, answers, coded: (own) => { own.says = 'Sent.'; } });
    await handovers.prepare({ page, userId: 'publisher' });
    Object.assign(page, { presses: 0, looks: 0 });
    return handovers.finish({ page, userId: 'publisher', id: 'h1', code }).finally(() => assert.equal(page.presses, 1));
  };
  // The site answers long after the press.
  const slow = await pressed([...Array(12).fill(''), 'Thanks, we have it.']);
  assert.deepEqual([slow.sent, slow.taken], [true, false]);
  assert.match(slow.page.text, /Thanks, we have it\.$/);
  // It never answers. The form can have gone out all the same.
  await assert.rejects(pressed(['']), (error) => error.statusCode === 504 && /pressed the Submit button/.test(error.message));
  // The page looks at the form first and asks for its check late: it still gets the code.
  let reads = 0;
  const late = { ...check({ kind: 'turnstile', shown: false }), get asked() { return reads > 24; }, get n() { reads += 1; return 0; } };
  const done = await pressed([''], late);
  assert.deepEqual([done.sent, done.taken], [true, true]);
});

test("a check in another site's frame is ticked on that site", async () => {
  const page = fakePage({ checks: [check({ kind: 'turnstile' })] }), copy = { ...page.frame };
  const inner = { ...copy, url: () => 'https://forms.example/embed/42?x=1#top' }, blank = { ...copy, url: () => 'about:srcdoc', parentFrame: () => inner };
  const at = async (frame) => {
    page.frames = () => [page.mainFrame(), frame];
    page.mainFrame().evaluate = async (fn) => (fn === readChecks ? { kinds: [], checks: [] } : fn === fieldsOf ? { fields: [], hidden: [] } : false);
    return (await desk().prepare({ page, userId: 'publisher' })).at;
  };
  assert.equal(await at(inner), 'https://forms.example/embed/42?x=1');
  assert.equal(await at(blank), 'https://forms.example/embed/42?x=1');
  assert.equal(await at({ ...copy, url: () => 'https://tools.example/form' }), '');
});

test('a check that comes only after a step is asked for once the agent took it again', async () => {
  // index.dodopayments.com, 29 December: Submit opens a sign-in window, and the check is in there.
  const checks = [], handovers = desk(), page = fakePage({ checks, script: true, button: { text: 'Send me a magic link', off: false } });
  assert.deepEqual(await handovers.prepare({ page, userId: 'publisher', submit: 'Send me a magic link' }), { later: true, missing: [] });
  assert.deepEqual([page.visits, page.routes], [1, 1]);          // the stand-in stays, so the window opens with it
  checks.push(check({ kind: 'turnstile' }));
  const ready = await handovers.prepare({ page, userId: 'publisher', submit: 'Send me a magic link' });
  assert.deepEqual([ready.kind, ready.button, ready.closes, page.visits], ['turnstile', 'Send me a magic link', false, 1]);
});

test('a page whose check never comes is given back instead of asked for ever', async () => {
  const handovers = desk(), page = fakePage({ script: true });
  for (let round = 0; round < 2; round += 1) assert.equal((await handovers.prepare({ page, userId: 'publisher' })).later, true);
  await assert.rejects(handovers.prepare({ page, userId: 'publisher' }), { statusCode: 410 });
  assert.deepEqual([page.visits, page.routes], [2, 0]);
  await assert.rejects(handovers.prepare({ page, userId: 'publisher' }), { statusCode: 404 });
  assert.equal(page.visits, 2);
});

test("the form is sent with its own button, and the answer read is the site's", async () => {
  // The button is off until the code is there (toolfame.com), and "Sending..." is not the answer yet.
  const handovers = desk(), page = fakePage({ checks: [check({ kind: 'turnstile' })], button: { text: 'Submit', off: true },
    answers: ['Sending...', 'Sending...', 'Thanks, we have it.'] });
  assert.equal((await handovers.prepare({ page, userId: 'publisher' })).submit, 'Submit');
  const done = await handovers.finish({ page, userId: 'publisher', id: 'h1', code });
  assert.deepEqual([done.taken, done.sent, done.asked_again, page.presses], [true, true, false, 1]);
  assert.match(done.page.text, /Thanks, we have it\.$/);
  await assert.rejects(handovers.finish({ page, userId: 'publisher', id: 'h1', code }), { statusCode: 404 });   // once
});

/** Get the page ready and give it the code, as OMA does. */
async function ticked(page) {
  const handovers = desk();
  await handovers.prepare({ page, userId: 'publisher', submit: 'Continue' });
  return handovers.finish({ page, userId: 'publisher', id: 'h1', code });
}
const putBack = (widget) => () => { widget.resets += 1; widget.given = false; };

test('a site that puts its check back at once is waited for, and says what to fill in next', async () => {
  // auth.webcatalog.io, 29 December: "Continue" uses the code and resets the check in its closed window. Seconds later the
  // site has sent an email, and the same page asks for the code in it.
  const widget = check({ kind: 'turnstile', shown: false, resets: 0 });
  const page = fakePage({ checks: [widget], button: { text: 'Continue', off: false }, busy: 4, asks: ['Code'],
    answers: ['', '', '', '', 'Check your inbox. Enter the code we sent.'], pressed: putBack(widget) });
  const done = await ticked(page);
  assert.deepEqual([done.sent, done.asked_again, done.fields, page.presses], [true, false, ['Code'], 1]);
  assert.match(done.page.text, /Enter the code we sent\.$/);
  assert.equal(page.heard(), 0);                // it no longer listens to the page's requests
});

test('a site that asks for the check again has not taken the form', async () => {
  // On show again beside other words; or in a window that is closed, on a page that says what it said before.
  for (const [shown, answer] of [[true, 'Please try again.'], [false, '']]) {
    const widget = check({ kind: 'turnstile', shown, resets: 0 });
    const page = fakePage({ checks: [widget], button: { text: 'Continue', off: false }, answers: [answer], pressed: putBack(widget) });
    assert.equal((await ticked(page)).asked_again, true);
  }
});

test('a page that sends its form as the code comes is not pressed again', async () => {
  const goesOn = (page) => { page.button = null; page.says = 'Check your inbox.'; };
  const page = fakePage({ checks: [check({ kind: 'turnstile' })], button: { text: 'Continue', off: false }, coded: goesOn });
  const done = await ticked(page);
  assert.deepEqual([done.sent, page.presses], [true, 0]);
  assert.match(done.page.text, /Check your inbox\.$/);
  // A button that is still there and stays off is another matter: a field is missing, and nothing went out.
  const stuck = fakePage({ checks: [check({ kind: 'turnstile' })], button: { text: 'Continue', off: 'always' }, coded: (own) => { own.says = 'Verified'; } });
  await assert.rejects(ticked(stuck), (error) => error.statusCode === 409 && /stays off/.test(error.message));
});

test('without a button to press nothing counts as sent', async () => {
  // launched.tools has no form of its own around its button: only the agent knows which one sends it.
  const handovers = desk(), page = fakePage({ checks: [check({ kind: 'turnstile' })] });
  // OMA asks the agent for the button's words when it finds none.
  assert.equal((await handovers.prepare({ page, userId: 'publisher', submit: 'List my tool' })).button, '');
  const done = await handovers.finish({ page, userId: 'publisher', id: 'h1', code });
  assert.deepEqual([done.taken, done.sent], [true, false]);
  assert.match(done.next, /"List my tool" button.*Press the form's own button/);
});
