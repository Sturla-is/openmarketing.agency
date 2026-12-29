import assert from 'node:assert/strict';
import { test } from 'node:test';

import { checkOf, chosen, createHandovers, fieldsOf, findButton, hasCheck, isWall, missingFrom, readChecks, standIn } from './handover.js';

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
  for (const fn of [standIn, readChecks, fieldsOf, findButton, isWall, hasCheck]) {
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
  assert.equal(chosen([check({ gone: true }), check({ score: true })]), null);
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

/**
 * A page whose frames answer the functions sent into them. `checks` is what the stand-ins were asked for, `button` the
 * form's own one ({ text, off }), and `answers` what the page shows at each look after it was pressed. `script`: the page
 * brings the check's script, whatever it asks for.
 */
function fakePage({ checks = [], wall = false, button = null, answers = [], script = false } = {}) {
  const frame = { isDetached: () => false, url: () => 'https://tools.example/submit', given: [],
    evaluate: async (fn, arg) => {
      if (fn === readChecks) return { kinds: [], checks };
      if (fn === fieldsOf) return { fields: [], hidden: [] };
      if (fn === isWall) return wall;
      if (fn === hasCheck) return script || wall || checks.length > 0;
      if (arg?.slot) { frame.given.push(arg); checks[0].given = true; }
      return undefined;
    },
    evaluateHandle: async (fn) => ({ asElement: () => (fn === findButton && button ? element : null) }) };
  const element = { click: async () => { page.presses += 1; },
    evaluate: async (fn) => (/disabled/.test(fn.toString()) ? button.off && !checks[0].given : button.text) };
  // The stand-in's own box is part of the page's text, and changes as the code comes.
  const text = () => `${checks[0]?.given ? 'The check is done.' : 'The owner ticks this check.'} ${page.presses ? answers[Math.min(page.looks++, answers.length - 1)] : ''}`.trim();
  const page = { frames: () => [frame], mainFrame: () => frame, url: () => 'https://tools.example/submit', routes: 0, visits: 0, presses: 0, looks: 0,
    waitForLoadState: async () => {},
    route: async () => { page.routes += 1; }, unroute: async () => { page.routes -= 1; }, goto: async () => { page.visits += 1; },
    waitForTimeout: async () => {}, evaluate: async () => text(), title: async () => 'Submit' };
  return Object.assign(page, { frame });
}

const desk = () => { let time = 0; return createHandovers({ log: () => {}, now: () => { time += 500; return time; }, makeId: () => 'h1' }); };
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

test('a page with nothing to tick is left as it was', async () => {
  const other = fakePage();                     // a text CAPTCHA, say: loading the page again would empty its form
  await assert.rejects(desk().prepare({ page: other, userId: 'publisher' }), { statusCode: 404 });
  assert.deepEqual([other.visits, other.routes], [0, 0]);
  // Only a score: the page is loaded once more with its own check, and not asked for a tick again soon.
  const handovers = desk(), page = fakePage({ checks: [check({ score: true })] });
  await assert.rejects(handovers.prepare({ page, userId: 'publisher' }), { statusCode: 410 });
  assert.deepEqual([page.visits, page.routes], [2, 0]);
  await assert.rejects(handovers.prepare({ page, userId: 'publisher' }), { statusCode: 404 });
  assert.equal(page.visits, 2);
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

test('without a button to press nothing counts as sent', async () => {
  // launched.tools has no form of its own around its button: only the agent knows which one sends it.
  const handovers = desk(), page = fakePage({ checks: [check({ kind: 'turnstile' })] });
  // OMA asks the agent for the button's words when it finds none.
  assert.equal((await handovers.prepare({ page, userId: 'publisher', submit: 'List my tool' })).button, '');
  const done = await handovers.finish({ page, userId: 'publisher', id: 'h1', code });
  assert.deepEqual([done.taken, done.sent], [true, false]);
  assert.match(done.next, /"List my tool" button.*Press the form's own button/);
});
