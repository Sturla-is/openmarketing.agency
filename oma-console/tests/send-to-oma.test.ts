/** "Send to OMA": what its bookmark does on a site's page, and what comes back to the Console from it. */

import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";

import { bookmarkFile, broughtTick, keptBookmark, nextTry, pageAfter, rememberBookmark, sendToOma, tickAddress, tickLine, tickOver, type SiteCheck }
  from "../lib/publications/send-to-oma";
import { routeShape } from "../lib/shared/product-analytics";

const check: SiteCheck = { kind: "turnstile", sitekey: "0x4AAA", action: "signup", cdata: "", enterprise: false, invisible: false, score: false };
const code = `0.${"x".repeat(300)}`;

type Kept = { ticked?: Record<string, string>; badge?: string; answers?: string; box?: boolean; library?: boolean; blocks?: boolean;
  throws?: boolean; refuses?: boolean };

/** Presses the bookmark on a page: what it draws, and where it goes. `ticked` are the page's own answered fields, `badge` the one
 *  of a score it asked for by itself, and `answers` what its check says when asked. `box`: the page has a check of its own. With
 *  `blocks` it lets no script of another company in, with `throws` it forbids the address, and with `refuses` nothing is drawn. */
function press(address: string, { ticked = {}, badge, answers, box = false, library = true, blocks = false, throws = false, refuses = false }: Kept = {}) {
  type Made = { tag: string; text: string; parent?: Made; gone?: boolean; onerror?: () => void; onclick?: () => void };
  const drawn: { sitekey: string; action?: string; size?: string; callback: (code: string) => void }[] = [];
  const scripts: string[] = [];
  const all: Made[] = [];
  const timers: (() => void)[] = [];
  const element = (tag: string) => {
    const made = { tag, text: "", gone: false, style: {}, parent: undefined as Made | undefined, remove() { made.gone = true; },
      append(child: Made) { child.parent = made; if (blocks && child.tag === "script") child.onerror?.(); },
      set textContent(text: string) { made.text = text; }, set src(src: string) { if (throws) throw new TypeError("TrustedScriptURL"); scripts.push(src); } };
    all.push(made);
    return made;
  };
  const within = (tag: string, place?: Made): boolean => Boolean(place) && (place!.tag === tag || within(tag, place!.parent));
  const at = new URL(address);
  const scores: { sitekey: string; action?: string }[] = [];
  let href = address, entries = 1;
  const page = {
    location: {
      origin: at.origin, pathname: at.pathname, hash: at.hash,
      get href() { return href; }, set href(to: string) { href = to; entries += 1; }, replace(to: string) { href = to; },
    },
    document: {
      documentElement: element("html"), body: element("body"), createElement: element, getElementById: () => null,
      querySelector: () => (box ? {} : null),
      querySelectorAll: (selector: string) => [...(badge && selector.includes("g-recaptcha-response") ? [{ value: badge, closest: () => ({}) }] : []),
        ...Object.entries(ticked).filter(([name]) => selector.includes(`"${name}"`)).map(([, value]) => ({ value, closest: () => null }))],
    },
    setInterval: (look: () => void) => timers.push(look), clearInterval: (timer: number) => { timers[timer - 1] = () => {}; },
    turnstile: undefined as unknown,
  };
  const found = { render: (_: unknown, options: (typeof drawn)[0]) => { drawn.push(options); return "w"; }, getResponse: () => answers,
    ready: (then: () => void) => then(),
    execute: (sitekey: string, options?: { action?: string }) => { scores.push({ sitekey, ...options }); return refuses ? Promise.reject(new Error("Invalid site key")) : Promise.resolve(code); } };
  // The real one says "DOM Element does not exist in body" in the page's console, and gives nothing back.
  const hcaptcha = { ...found, render: (place: Made, options: (typeof drawn)[0]) => (refuses || !within("body", place) ? undefined : found.render(place, options)) };
  if (library) page.turnstile = found;
  vm.runInNewContext(decodeURIComponent(sendToOma("https://oma.example").replace(/^javascript:/, "")),
    Object.assign(page, { window: page, hcaptcha: library ? hcaptcha : undefined, grecaptcha: { ...found, enterprise: found } }));
  return { drawn, scripts, scores, went: () => href, entries: () => entries,
    reads: () => all.filter((made) => made.text && !made.gone).map((made) => made.text).join(" | "),
    click: (text: string) => { const button = all.find((made) => made.text === text && !made.gone); assert.ok(button?.onclick, text); button.onclick(); },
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

test("a tick is found wherever the page keeps it, and a score the page got for itself is no tick", () => {
  const address = tickAddress("https://toolhub.example/signup", check);
  // A page can keep the code of its check to itself, or in a field with a name of its own.
  assert.deepEqual(brought(press(address, { answers: code }).went())?.codes.turnstile, code);
  // reCAPTCHA v3 fills a field in its badge on every page of some sites. The box beside it is still to be ticked.
  const both = press(tickAddress("https://toolhub.example/signup", { ...check, kind: "recaptcha" }), { badge: "0".repeat(300) });
  assert.equal(both.drawn.length, 1);
  assert.deepEqual(brought(press("https://toolhub.example/signup", { badge: "0".repeat(300) }).went())?.codes, {});
});

test("a check that only scores gives its code to the press alone", async () => {
  const asked: SiteCheck = { ...check, kind: "recaptcha", sitekey: "6Lc", action: "submit_startup", invisible: true, score: true };
  const page = press(tickAddress("https://toolhub.example/robots.txt", asked));
  assert.match(page.reads(), /Nothing to tick/);
  await new Promise(setImmediate);
  assert.deepEqual([page.drawn, page.scores], [[], [{ sitekey: "6Lc", action: "submit_startup" }]]);
  assert.deepEqual(brought(page.went())?.codes, { recaptcha: code });
  // Its script has to name the key, and a company's own edition has a script of its own.
  const src = (enterprise: boolean) => { const bare = press(tickAddress("https://toolhub.example/", { ...asked, enterprise }), { library: false }); return bare.scripts[0] ?? ""; };
  assert.equal(src(false), "");                 // the fake page always has Google's, as sites with a score do
  // The key works only on its own site: OMA hears that nothing came, and opens the next page.
  const wrong = press(tickAddress("https://toolhub.example/signup", asked), { refuses: true, box: true });
  await new Promise(setImmediate);
  assert.deepEqual(brought(wrong.went()), { page: "https://toolhub.example/signup", codes: {} });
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
  for (const kept of [{ library: false, blocks: true }, { library: false, throws: true }, { refuses: true }]) {
    // The plain page has no box of its own: OMA hears it and opens the site's own page next.
    const first = press(plain, kept);
    first.later();
    assert.deepEqual(brought(first.went()), { page: "https://toolhub.example/robots.txt", codes: {} });
    // The site's own page has one, so the owner ticks that.
    const second = press(own, { ...kept, box: true });
    second.later();
    assert.equal(second.went(), own);
    assert.match(second.reads(), /tick the box on the page itself/);
    assert.doesNotMatch(second.reads(), /loading/, "nothing is on its way any more");
  }
});

test("an owner whose browser hides the box is never stuck on the card", () => {
  // An ad blocker can stop the box alone: the check says it was drawn, and nothing is there to see.
  const page = press(tickAddress("https://toolhub.example/robots.txt", check));
  assert.equal(page.drawn.length, 1);
  page.click("No box after a few seconds?");
  assert.deepEqual(brought(page.went()), { page: "https://toolhub.example/robots.txt", codes: {} });
  // A check without a box sends nobody looking for one.
  for (const more of [{ kind: "recaptcha", score: true }, { kind: "recaptcha", invisible: true }, { invisible: true }] as Partial<SiteCheck>[]) {
    const quiet = press(tickAddress("https://toolhub.example/", { ...check, ...more }));
    assert.match(quiet.reads(), /Nothing to tick here.*One moment/);
    assert.doesNotMatch(quiet.reads(), /box/i);
    quiet.click("Nothing after a few seconds?");
    assert.deepEqual(brought(quiet.went())?.codes, {});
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

test("the file with OMA's logo holds the very same bookmark, the way browsers import one", () => {
  const logo = "data:image/png;base64,iVBORw0KGgo=", file = bookmarkFile("https://oma.example", logo);
  assert.match(file, /^<!DOCTYPE NETSCAPE-Bookmark-file-1>\n/, "browsers know a bookmarks file by its first line");
  const [, address, icon, name] = /^<DT><A HREF="([^"]*)" ICON="([^"]*)">([^<]*)<\/A>$/m.exec(file) ?? assert.fail("the bookmark has a line of its own");
  assert.equal(address, sendToOma("https://oma.example"), "a logo belongs to an address, so the bookmark that is on the bar already gets it too");
  assert.deepEqual([icon, name], [logo, "Send to OMA"]);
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

test("the owner reads where their tick stands", () => {
  const at = (state: Parameters<typeof tickLine>[0]["state"], says = "") => tickLine({ state, says, site: "toolhub.example" });
  assert.equal(at("waiting"), "");
  assert.match(at("sent"), /^OMA sent the form on toolhub\.example/);
  assert.match(at("refused"), /asked for the check again/);
  assert.equal(at("again", "OMA asks once more."), "OMA asks once more.");
  assert.deepEqual((["waiting", "opening", "ready", "sending", "sent", "refused", "again"] as const).filter((state) => tickOver({ state })),
    ["sent", "refused", "again"]);
});

type State = Parameters<typeof tickLine>[0]["state"];
const waits = (site: string, state: State, more: Partial<SiteCheck> = {}) =>
  ({ site, state, pages: [`https://${site}/submit`, `https://${site}/robots.txt`], tried: true, check: { ...check, ...more } });
const next = (ticks: ReturnType<typeof waits>[], page: string, codes = {}) => nextTry(ticks, { page, codes });

test("a bookmark that brought nothing OMA can use leads to the site's next page", () => {
  const over = waits("account.toolhub.example", "sent"), other = waits("other.example", "waiting"), opened = waits("account.toolhub.example", "opening");
  const [own, plain] = opened.pages.map((page) => tickAddress(page, check));
  // The site sent their browser to its sign-in, on another name and without the # part.
  const signIn = "https://auth.toolhub.example/login";
  assert.equal(next([over, other, opened], signIn)?.page, plain);
  assert.equal(next([over, opened, other], "https://other.example/submit")?.page, tickAddress(other.pages[1], check));
  assert.equal(next([over, other], signIn), undefined, "a check nobody opened is not guessed");
  const { text, page, again } = next([opened], opened.pages[0])!;
  assert.deepEqual([page, again], [plain, false]);
  assert.match(text, /showed no box.*press “Send to OMA” there/);
  // The bookmark names a page without what follows its "?", and a site can add its www.
  const plan = { ...opened, pages: [`${opened.pages[0]}/?plan=free`, opened.pages[1]] };
  assert.equal(next([plan], "https://www.account.toolhub.example/submit")?.page, plain);
  assert.equal(next([{ ...plan, pages: plan.pages.toReversed() }], signIn)?.page, plain, "only the form's own page sends a visitor away");
  // Two campaigns can wait on one site: the one they opened is meant.
  const second = { ...opened, state: "waiting" as const, check: { ...check, sitekey: "0x9" } };
  assert.equal(next([second, opened], opened.pages[0])?.page, plain);
  assert.match(next([opened], opened.pages[0], { recaptcha: code })!.text, /another box than the one OMA needs/);
  assert.equal(next([opened], opened.pages[1], { recaptcha: code })?.page, own);
  // They ticked a box of that sign-in: it is another one than OMA needs.
  assert.match(next([opened], signIn, { turnstile: code })!.text, /box on auth\.toolhub\.example.*the one on account\.toolhub\.example/);
  // Some checks have no box anywhere.
  for (const more of [{ score: true }, { invisible: true }]) {
    assert.doesNotMatch(next([waits("account.toolhub.example", "ready", more)], opened.pages[0])!.text, /box|tick/);
  }
  assert.equal(pageAfter({ pages: [own], check }, own), undefined, "a site with only one page leads nowhere else");
});

test("an owner who saw no box on any page hears what hides it, and can go on without the site", () => {
  const opened = waits("toolhub.example", "ready"), only = { ...opened, pages: [opened.pages[1]] };
  // The last page is not followed by the first one again, round and round. A site can also have just one.
  for (const tick of [opened, only]) {
    const { text, page, again } = next([tick], opened.pages[1])!;
    assert.deepEqual([page, again], [tickAddress(opened.pages[1], check), true]);
    assert.match(text, /came up there for OMA.*ad blocker.*Shields.*open the page again.*Skip/);
  }
  // They ticked another box on the only page: it is that page again, and the words say so.
  const other = next([only], only.pages[0], { recaptcha: code })!;
  assert.deepEqual([other.page, other.again], [tickAddress(only.pages[0], check), true]);
  assert.match(other.text, /another box than the one OMA needs\. Open the page again/);
  // Nobody knows that it works there when the site kept OMA out.
  const guessed = next([{ ...opened, tried: false }], opened.pages[1])!;
  assert.match(guessed.text, /couldn’t try.*ad blocker.*Skip/);
  assert.doesNotMatch(guessed.text, /came up there for OMA/);
  for (const more of [{ score: true }, { invisible: true }]) {
    assert.doesNotMatch(next([waits("toolhub.example", "ready", more)], opened.pages[1])!.text, /box|tick/);
  }
});

test("product analytics never gets the code a tick brings", () => {
  assert.equal(routeShape(`https://oma.example/tick#${code}`), "/tick");
});
