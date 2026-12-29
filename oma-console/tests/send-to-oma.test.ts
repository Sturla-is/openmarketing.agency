/** "Send to OMA": what its bookmark does on a site's page, and what comes back to the Console from it. */

import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";

import { broughtTick, keptBookmark, meantTick, otherPage, plainPage, rememberBookmark, sendToOma, tickAddress, tickLine, tickOver, type SiteCheck }
  from "../lib/publications/send-to-oma";
import { routeShape } from "../lib/shared/product-analytics";

const check: SiteCheck = { kind: "turnstile", sitekey: "0x4AAA", action: "signup", cdata: "", enterprise: false, invisible: false };
const code = `0.${"x".repeat(300)}`;

/** Presses the bookmark on a page: what it draws, and where it goes. `ticked` are the page's own answered fields. With `blocks`
 *  the page lets no script of another company in, and with `refuses` the check won't be drawn. */
function press(address: string, { ticked = {}, library = true, blocks = false, refuses = false }:
  { ticked?: Record<string, string>; library?: boolean; blocks?: boolean; refuses?: boolean } = {}) {
  type Made = { tag: string; text: string; parent?: Made; gone?: boolean; onerror?: () => void };
  const drawn: { sitekey: string; action?: string; size?: string; callback: (code: string) => void }[] = [];
  const scripts: string[] = [];
  const all: Made[] = [];
  const timers: (() => void)[] = [];
  const element = (tag: string) => {
    const made = { tag, text: "", gone: false, style: {}, parent: undefined as Made | undefined, remove() { made.gone = true; },
      append(child: Made) { child.parent = made; if (blocks && child.tag === "script") child.onerror?.(); },
      set textContent(text: string) { made.text = text; }, set src(src: string) { scripts.push(src); } };
    all.push(made);
    return made;
  };
  const within = (tag: string, place?: Made): boolean => Boolean(place) && (place!.tag === tag || within(tag, place!.parent));
  const at = new URL(address);
  let href = address, entries = 1;
  const page = {
    location: {
      origin: at.origin, pathname: at.pathname, hash: at.hash,
      get href() { return href; }, set href(to: string) { href = to; entries += 1; }, replace(to: string) { href = to; },
    },
    document: {
      documentElement: element("html"), body: element("body"), createElement: element, getElementById: () => null,
      querySelectorAll: (selector: string) => Object.entries(ticked).filter(([name]) => selector.includes(`"${name}"`)).map(([, value]) => ({ value })),
    },
    setInterval: (look: () => void) => timers.push(look), clearInterval: (timer: number) => { timers[timer - 1] = () => {}; },
    turnstile: undefined as unknown,
  };
  const found = { render: (_: unknown, options: (typeof drawn)[0]) => { drawn.push(options); return "w"; }, execute: () => {} };
  // The real one says "DOM Element does not exist in body" in the page's console, and gives nothing back.
  const hcaptcha = { ...found, render: (place: Made, options: (typeof drawn)[0]) => (refuses || !within("body", place) ? undefined : found.render(place, options)) };
  if (library) page.turnstile = found;
  vm.runInNewContext(decodeURIComponent(sendToOma("https://oma.example").replace(/^javascript:/, "")),
    Object.assign(page, { window: page, hcaptcha: library ? hcaptcha : undefined, grecaptcha: { ...found, enterprise: found } }));
  return { drawn, scripts, went: () => href, entries: () => entries,
    reads: () => all.filter((made) => made.text && !made.gone).map((made) => made.text).join(" | "),
    loaded: () => { page.turnstile = found; },
    later: () => { for (let looks = 0; looks < 80; looks += 1) timers.forEach((_, timer) => timers[timer]()); } };
}

/** What came to OMA from the site. */
function brought(address: string) {
  const all = broughtTick(new URL(address).hash);
  return all && { page: all.page, codes: all.codes };
}

test("the bookmark draws the site's own check on its page and brings the code to OMA", () => {
  const address = tickAddress("https://toolhub.example/signup?plan=free#top", check);
  assert.ok(address.startsWith("https://toolhub.example/signup?plan=free#oma="), "the site never gets the part behind the #");
  const page = press(address);
  assert.equal(page.went(), address, "nothing leaves before the tick");
  assert.deepEqual([page.drawn[0].sitekey, page.drawn[0].action], ["0x4AAA", "signup"]);
  page.drawn[0].callback(code);
  assert.ok(page.went().startsWith("https://oma.example/tick#"), "the code comes to this Console, behind a #");
  assert.equal(page.entries(), 1, "a tab with nothing to go back to may close itself");
  assert.deepEqual(brought(page.went()), { page: "https://toolhub.example/signup", codes: { turnstile: code } });
});

test("a box already ticked on the page goes to OMA at once, also where the page dropped the # part", () => {
  for (const address of [tickAddress("https://toolhub.example/signup", check), "https://toolhub.example/signup"]) {
    const page = press(address, { ticked: { "cf-turnstile-response": code } });
    assert.deepEqual(page.drawn, []);
    assert.deepEqual(brought(page.went())?.codes, { turnstile: code });
  }
  // Pressed too early on such a page: OMA hears it, and says what to do.
  assert.deepEqual(brought(press("https://toolhub.example/signup").went()), { page: "https://toolhub.example/signup", codes: {} });
});

test("each kind of check loads its own provider's script when the page has none", () => {
  const src = (kind: SiteCheck["kind"], more: Partial<SiteCheck> = {}) => {
    const asked = tickAddress("https://toolhub.example/", { ...check, kind, ...more });
    const page = press(asked, { library: false });
    return page.scripts[0];
  };
  assert.match(src("turnstile"), /^https:\/\/challenges\.cloudflare\.com\/turnstile\/v0\/api\.js\?/);
  // An invisible check has no box: it is asked to run, and shows its pictures only when it wants to.
  const invisible = press(tickAddress("https://toolhub.example/", { ...check, kind: "recaptcha", invisible: true }));
  assert.equal(invisible.drawn[0].size, "invisible");
});

test("hCaptcha's box is drawn inside the page's body, the only place it accepts", () => {
  const page = press(tickAddress("https://toolhub.example/robots.txt", { ...check, kind: "hcaptcha" }));
  assert.equal(page.drawn.length, 1);
  page.drawn[0].callback(code);
  assert.deepEqual(brought(page.went())?.codes, { hcaptcha: code });
});

test("where no box can show, the owner is led on instead of looking at an empty card", () => {
  const asked: SiteCheck = { ...check, kind: "hcaptcha" };
  const plain = tickAddress("https://toolhub.example/robots.txt", asked), own = tickAddress("https://toolhub.example/signup", asked);
  for (const kept of [{ library: false, blocks: true }, { refuses: true }]) {
    // The plain page has no box of its own: OMA hears it and opens the site's own page next.
    const first = press(plain, kept);
    first.later();
    assert.deepEqual(brought(first.went()), { page: "https://toolhub.example/robots.txt", codes: {} });
    // The site's own page has one, so the owner ticks that.
    const second = press(own, kept);
    second.later();
    assert.equal(second.went(), own);
    assert.match(second.reads(), /tick the box on the page itself/);
    assert.doesNotMatch(second.reads(), /loading/, "nothing is on its way any more");
  }
});

test("the card says that its box is loading until it is there", () => {
  const page = press(tickAddress("https://toolhub.example/robots.txt", check), { library: false });
  assert.match(page.reads(), /The box is loading/);
  page.loaded();
  page.later();
  assert.equal(page.drawn.length, 1);
  assert.doesNotMatch(page.reads(), /loading/);
});

test("an owner with a bookmark from an older OMA is asked to swap it", (t) => {
  const store = new Map<string, string>();
  const localStorage = { getItem: (name: string) => store.get(name) ?? null, setItem: (name: string, value: string) => void store.set(name, value) };
  Object.assign(globalThis, { window: { localStorage } });
  t.after(() => { Reflect.deleteProperty(globalThis, "window"); });
  assert.equal(keptBookmark(), "none");
  // The first bookmarks did not say which one they are, and a browser keeps the code it was given.
  const first = broughtTick(`#${encodeURIComponent(JSON.stringify({ page: "https://toolhub.example/robots.txt", codes: { recaptcha: code } }))}`);
  rememberBookmark(first!.mark);
  assert.equal(keptBookmark(), "old");
  const page = press(tickAddress("https://toolhub.example/robots.txt", check));
  page.drawn[0].callback(code);
  rememberBookmark(broughtTick(new URL(page.went()).hash)!.mark);
  assert.equal(keptBookmark(), "current");
  Object.assign(globalThis, { window: {} });
  assert.equal(keptBookmark(), "none", "a browser that can't remember is shown the bookmark each time");
});

test("the bookmark is one line that any browser keeps", () => {
  const bookmark = sendToOma("https://oma.example");
  assert.match(bookmark, /^javascript:[^\s"<>]+$/);
  assert.doesNotMatch(decodeURIComponent(bookmark), /\n|(?<!:)\/\//, "a comment would swallow the rest of its one line");
});

test("only a tick is taken from the address", () => {
  const hash = (value: unknown) => `#${encodeURIComponent(JSON.stringify(value))}`;
  assert.equal(broughtTick(""), null);
  assert.equal(broughtTick("#top"), null);
  assert.equal(broughtTick(hash({ page: "javascript:alert(1)", codes: {} })), null);
  assert.equal(broughtTick(hash({ page: "https://toolhub.example/", codes: null })), null);
  assert.deepEqual(broughtTick(hash({ page: "https://toolhub.example/", codes: { turnstile: code, recaptcha: "", other: "x", hcaptcha: 5 } })),
    { page: "https://toolhub.example/", codes: { turnstile: code }, mark: 1 });
});

test("the owner reads where their tick stands, and a site that hides its box has a plain page", () => {
  const at = (state: Parameters<typeof tickLine>[0]["state"], says = "") => tickLine({ state, says, site: "toolhub.example" });
  assert.equal(at("waiting"), "");
  assert.match(at("sent"), /^OMA sent the form on toolhub\.example/);
  assert.match(at("refused"), /asked for the check again/);
  assert.equal(at("again", "OMA asks once more."), "OMA asks once more.");
  assert.deepEqual((["waiting", "opening", "ready", "sending", "sent", "refused", "again"] as const).filter((state) => tickOver({ state })),
    ["sent", "refused", "again"]);
  assert.equal(plainPage("https://toolhub.example/signup?plan=free"), "https://toolhub.example/robots.txt");
});

test("a bookmark pressed where there is no box leads to a page that has one", () => {
  const waits = (site: string, state: Parameters<typeof tickLine>[0]["state"]) => ({ site, state, url: `https://${site}/submit`, check });
  const over = waits("account.toolhub.example", "sent");
  const other = waits("other.example", "waiting");
  const opened = waits("account.toolhub.example", "opening");
  const signIn = "https://auth.toolhub.example/login";
  // The site sent their browser to its sign-in, on another name and without the # part.
  assert.equal(meantTick([over, other, opened], signIn), opened);
  assert.equal(meantTick([over, opened, other], "https://other.example/submit"), other);
  assert.equal(meantTick([over, other], signIn), undefined, "a check nobody opened is not guessed");
  assert.equal(otherPage(opened, signIn), tickAddress("https://account.toolhub.example/robots.txt", check));
  // No box on the plain page either: the site's own page is the one left to try.
  assert.equal(otherPage(opened, "https://account.toolhub.example/robots.txt"), tickAddress("https://account.toolhub.example/submit", check));
});

test("product analytics never gets the code a tick brings", () => {
  assert.equal(routeShape(`https://oma.example/tick#${code}`), "/tick");
});
