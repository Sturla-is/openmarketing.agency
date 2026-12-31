/**
 * "Send to OMA", the bookmark an owner presses on a site whose check refuses OMA's browser. It takes the tick from the page,
 * or shows the site's own check in the middle of it, and opens OMA with the one-time code. Nothing else leaves the page.
 *
 * The page is opened with what the bookmark needs behind its "#" (`tickAddress`), a part browsers never send to the site.
 * The bookmark is the same for every site, so an owner adds it once per browser.
 */

import type { BrowserStep } from "@/lib/server/agent/agent-live-browser";
import type { Tick } from "@/lib/server/agent/agent-ticks";

export const bookmarkName = "Send to OMA";
/** Where the bookmark brings a code, behind the "#" as well: it reaches OMA only in the request the page then makes. */
export const tickPath = "/tick";
/** Raised whenever the bookmark's code below changes: a browser keeps the code it was given, so its owner has to add the new one. */
const markVersion = 4;

export type OnSite = NonNullable<BrowserStep["tick"]>;
export type SiteCheck = OnSite["check"];

/** The site's page, opened so that the bookmark can show its check there. */
export function tickAddress(url: string, { kind, sitekey, action, cdata, enterprise, invisible, score }: SiteCheck) {
  const address = new URL(url);
  address.hash = `oma=${encodeURIComponent(JSON.stringify([kind, sitekey, action, cdata, enterprise, invisible, score]))}`;
  return address.href;
}

/** There is nothing to tick: the check scores the browser, or looks at it without showing a box. */
export const onlyPress = ({ score, invisible }: Pick<SiteCheck, "score" | "invisible">) => score || invisible;

/** A page every site has, with no form on it and no sign-in before it. */
export const isPlain = (page: string) => /^\/(robots\.txt)?$/.test(URL.parse(page)?.pathname ?? "");

const place = (page: string) => siteOf(page) + (URL.parse(page)?.pathname ?? "").replace(/\/$/, "");

/** The page to open after `page`, ready for the bookmark: the other one OMA names, or undefined when the site has none. A page
 *  OMA doesn't name is where the site sent them from the form's own, such as its sign-in, so the plain one is next. */
export function pageAfter({ pages, check }: Pick<OnSite, "pages" | "check">, page: string) {
  if (pages.length < 2) return undefined;
  const at = pages.findIndex((own) => place(own) === place(page));
  return tickAddress(at < 0 ? pages.find(isPlain) ?? pages[1] : pages[(at + 1) % pages.length], check);
}

type Waiting = Pick<Tick, "site" | "state" | "pages" | "tried" | "check">;

/** The check a press was meant for that brought nothing for it: the one on that site, or else the one the owner just opened. A
 *  site that sends their browser to its sign-in drops the "#" part, and its sign-in can be on another name. */
function meantTick(ticks: Waiting[], page: string) {
  const opened = ({ state }: Waiting) => state === "opening" || state === "ready";
  const here = ticks.filter((tick) => !tickOver(tick) && tick.pages.some((own) => siteOf(own) === siteOf(page)));
  return here.find(opened) ?? here[0] ?? ticks.find(opened);
}

/** What the owner does next when `page` gave their bookmark nothing OMA can use: the words, and the page to open. `again`: it is
 *  the same one, because they have seen them all. */
export function nextTry(ticks: Waiting[], { page, codes }: Pick<BroughtTick, "page" | "codes">): { text: string; page: string; again: boolean } | undefined {
  const meant = meantTick(ticks, page);
  if (!meant) return undefined;
  const { pages, tried, check } = meant, quiet = onlyPress(check);
  const at = pages.findIndex((own) => place(own) === place(page));
  const same = tickAddress(pages[Math.max(at, 0)], check), next = pageAfter(meant, page) ?? same;
  const again = at >= 0 && next === same, there = `Open the ${again ? "page again" : "next one"} and press “${bookmarkName}” there`;
  if (Object.keys(codes).length) return { again, page: next, text: siteOf(page) === siteOf(next)
    ? `That was another box than the one OMA needs. ${there}: it shows up.`
    : `That was a box on ${siteOf(page)}. OMA needs the one on ${siteOf(next)}. ${there}.` };
  if (pages.length > 1 && at < pages.length - 1) return { again: false, page: next,
    text: quiet ? `That page gave OMA nothing. ${there}.` : `That page showed no box. ${there}${tried ? ": the box shows up" : ""}.` };
  const site = siteOf(pages[0]), skip = `Still ${quiet ? "nothing" : "no box"}? Press Skip on the card in Approvals, and OMA goes on without ${site}.`;
  return { again: true, page: same, text: tried
    ? `${quiet ? "That page works" : "The box came up there for OMA"}, so something in your browser blocks it, such as an ad blocker or Brave’s Shields. `
      + `Switch that off for ${site}, open the page again and press “${bookmarkName}”. ${skip}`
    : `OMA couldn’t try that page first, so it may not work there. Switch off any ad blocker for ${site} and try once more. ${skip}` };
}

// Text, because it runs in the site's page, where nothing can be imported. Lines are joined before use, so every statement
// ends with its semicolon and there are no comments inside:
// - OMA takes the site's place in the tab, because browsers let a tab with nothing to go back to close itself;
// - a box ticked on the page itself is taken as it is, also when the page keeps its code out of the usual field, and without
//   either OMA says what to do next;
// - reCAPTCHA v3 keeps the page's own score in its badge, in the same field: that is no tick;
// - a check that only scores gives its code to the press itself, so there is nothing to draw, and an invisible one may show
//   pictures but no box: for both the card says that there is nothing to tick;
// - a site's own open dialog would keep clicks from everything else, so it is closed;
// - hCaptcha draws only inside the page's body, so for it the card hangs there;
// - a page can keep the check out, by its script's address or as a whole. One with a box of its own is ticked itself, and for
//   any other OMA hears that and opens the next page;
// - the card says that its box is loading, because an empty card looks broken;
// - an ad blocker can stop the box without the page hearing of it, so the card always has a way on: OMA says what helps;
// - the puzzle pictures of reCAPTCHA and hCaptcha open beside the box at z-index 2000000000 and up, so this stays below.
const source = String.raw`(() => {
  const names = { turnstile: 'cf-turnstile-response', recaptcha: 'g-recaptcha-response', hcaptcha: 'h-captcha-response' };
  const send = (codes) => { location.replace(__OMA__ + '#' + encodeURIComponent(JSON.stringify({ page: location.origin + location.pathname, codes, mark: ${markVersion} }))); };
  const codes = {};
  for (const name in names) {
    const ticked = [...document.querySelectorAll('[name^="' + names[name] + '"],[id^="' + names[name] + '"]')].find((field) => field.value && !field.closest('.grecaptcha-badge'));
    let code = ticked?.value;
    if (!code && name !== 'recaptcha') { try { code = window[name]?.getResponse?.(); } catch { code = ''; } }
    if (code) codes[name] = code;
  }
  let ask = null;
  try { if (location.hash.startsWith('#oma=')) ask = JSON.parse(decodeURIComponent(location.hash.slice(5))); } catch { ask = null; }
  if (!ask || (codes[ask[0]] && !ask[6])) { send(codes); return; }
  const [kind, sitekey, action, cData, enterprise, invisible, score] = ask;
  const quiet = score || invisible;
  document.getElementById('oma-tick')?.remove();
  for (const open of document.querySelectorAll('dialog[open]')) open.close();
  const make = (parent, tag, css, text) => { const el = document.createElement(tag); el.style.cssText = css; if (text) el.textContent = text; parent.append(el); return el; };
  const back = make(kind === 'hcaptcha' ? document.body : document.documentElement, 'div', 'position:fixed;inset:0;z-index:1999999999;display:grid;place-items:center;background:rgba(10,37,48,.6);font:16px/1.5 system-ui,sans-serif');
  back.id = 'oma-tick';
  const card = make(back, 'div', 'box-sizing:border-box;width:min(360px,96vw);padding:24px 20px;border-radius:18px;background:#fff;color:#14232e;text-align:left');
  make(card, 'div', 'font-size:20px;font-weight:700', quiet ? 'Nothing to tick here' : 'Tick this box');
  const say = make(card, 'div', 'margin:4px 0 16px', quiet ? 'OMA gets what it needs by itself. If pictures come up, pick the right ones.' : 'OMA gets your tick and sends the form.');
  const loading = make(card, 'div', 'min-height:66px;color:#5b6a72', quiet ? 'One moment…' : 'The box is loading…');
  const place = make(card, 'div', '');
  const link = (text, go) => { make(card, 'button', 'margin:16px 16px 0 0;padding:0;border:0;background:none;color:#5b6a72;font:inherit;text-decoration:underline;cursor:pointer', text).onclick = go; };
  link(quiet ? 'Nothing after a few seconds?' : 'No box after a few seconds?', () => { send({}); });
  link('Close', () => { back.remove(); });
  const failed = () => {
    if (score || invisible || !document.querySelector('.cf-turnstile,.g-recaptcha,.h-captcha,[name^="cf-turnstile-response"],[name^="g-recaptcha-response"],[name^="h-captcha-response"]')) { send({}); return; }
    loading.remove();
    say.textContent = 'This page does not let its check show here. Close this, tick the box on the page itself, then press Send to OMA again.';
  };
  const got = (code) => { say.textContent = 'Got it. Opening OMA…'; send({ [kind]: code }); };
  const library = () => kind === 'turnstile' ? window.turnstile : kind === 'hcaptcha' ? window.hcaptcha : enterprise ? window.grecaptcha?.enterprise : window.grecaptcha;
  const draw = () => {
    const checks = library();
    if (score) {
      if (!checks?.execute) return false;
      checks.ready(() => { try { checks.execute(sitekey, action ? { action } : {}).then(got, failed); } catch { failed(); } });
      return true;
    }
    if (!checks?.render) return false;
    const options = { sitekey, callback: got };
    if (kind === 'turnstile') { if (action) options.action = action; if (cData) options.cData = cData; }
    else if (invisible) options.size = 'invisible';
    try {
      const widget = checks.render(place, options);
      if (widget === undefined) return false;
      if (!quiet) loading.remove();
      if (options.size) checks.execute(widget);
      return true;
    } catch { return false; }
  };
  if (draw()) return;
  const script = document.createElement('script');
  const render = '?render=' + (score ? encodeURIComponent(sitekey) : 'explicit');
  let looks = 0;
  const look = setInterval(() => { looks += 1; if (draw()) clearInterval(look); else if (looks > 60) { clearInterval(look); failed(); } }, 250);
  script.onerror = () => { clearInterval(look); failed(); };
  try {
    script.src = { turnstile: 'https://challenges.cloudflare.com/turnstile/v0/api.js', hcaptcha: 'https://js.hcaptcha.com/1/api.js', recaptcha: 'https://www.google.com/recaptcha/' + (enterprise ? 'enterprise.js' : 'api.js') }[kind] + render;
    document.documentElement.append(script);
  } catch { script.onerror(); }
})()`;

/** The bookmark's address, for the Console the owner has open now. */
export function sendToOma(origin: string) {
  const text = source.replace(/\n\s*/g, " ").replace("__OMA__", () => JSON.stringify(origin + tickPath));
  return `javascript:${encodeURIComponent(text)}`;
}

/** The same bookmark as a bookmarks file with OMA's `logo` in it, a picture as a data address. A browser takes a bookmark's
 *  picture from the page it opens, and this one opens none, so a dragged one gets a globe. Chrome keeps the picture of a file it
 *  imports, and shows it on every bookmark with that address, but not from 159 until 162 (crbug.com/596801331). Brave 159 drops it. */
export function bookmarkFile(origin: string, logo: string) {
  return ["<!DOCTYPE NETSCAPE-Bookmark-file-1>", '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">', "<TITLE>Bookmarks</TITLE>",
    "<H1>Bookmarks</H1>", "<DL><p>", `<DT><A HREF="${sendToOma(origin)}" ICON="${logo}">${bookmarkName}</A>`, "</DL><p>", ""].join("\n");
}

/** Saves that file from the Console the owner has open now, with the icon it serves as the logo. */
export async function saveBookmarkFile() {
  const response = await fetch("/icon.png");
  if (!response.ok) throw new Error(`OMA's logo didn't load: ${response.status}`);
  const picture = await response.blob();
  const logo = await new Promise<string>((done, failed) => {
    const reader = new FileReader();
    reader.onload = () => done(String(reader.result));
    reader.onerror = () => failed(reader.error);
    reader.readAsDataURL(picture);
  });
  const file = URL.createObjectURL(new Blob([bookmarkFile(window.location.origin, logo)], { type: "text/html" }));
  Object.assign(document.createElement("a"), { href: file, download: "send-to-oma.html" }).click();
  window.setTimeout(() => URL.revokeObjectURL(file), 4000);
}

/** `mark` is the version of the bookmark that brought it. The first bookmarks did not say theirs. */
export type BroughtTick = { page: string; codes: Partial<Record<SiteCheck["kind"], string>>; mark: number };

/** What the bookmark brought, from the "#" part of the address; null when the page was opened without it. */
export function broughtTick(hash: string): BroughtTick | null {
  try {
    const value: unknown = JSON.parse(decodeURIComponent(hash.replace(/^#/, "")));
    if (!value || typeof value !== "object" || !("page" in value) || !("codes" in value)) return null;
    const { page, codes } = value;
    if (typeof page !== "string" || !/^https?:\/\//.test(page) || !codes || typeof codes !== "object") return null;
    const kept = Object.entries(codes).filter(([kind, code]) => /^(turnstile|recaptcha|hcaptcha)$/.test(kind) && typeof code === "string" && code);
    return { page, codes: Object.fromEntries(kept), mark: "mark" in value && typeof value.mark === "number" ? value.mark : 1 };
  } catch {
    return null;
  }
}

/** A site's name, as the agent names it. */
export const siteOf = (url: string) => URL.parse(url)?.hostname.replace(/^www\./, "") ?? "";

type Standing = Pick<Tick, "state" | "says" | "site">;

/** Nothing is left to do for this tick: its form is out, or OMA asks for a new one by itself. */
export const tickOver = ({ state }: Pick<Tick, "state">) => state === "sent" || state === "refused" || state === "again";

/** Where a tick stands, in the owner's words; empty while it is simply their turn. */
export function tickLine({ state, says, site }: Standing) {
  if (state === "opening") return "OMA is getting its page ready. You can go on meanwhile.";
  if (state === "ready") return "OMA’s page is ready and waits for you.";
  if (state === "sending") return `OMA is sending the form on ${site}. This can take a minute.`;
  if (state === "sent") return `OMA sent the form on ${site} and carries on from there.`;
  if (state === "refused") return `${site} asked for the check again. OMA looks at it, and asks you once more if it needs you.`;
  return says;
}

const seenKey = "oma-send-to-oma";

/** This browser has brought a tick, so a bookmark of this version is in it. */
export function rememberBookmark(version: number) {
  try { window.localStorage.setItem(seenKey, String(version)); } catch { /* A private window forgets it: the card then shows the bookmark again. */ }
}

/** What this browser has: today's bookmark, one from an older OMA, or none that ever brought a tick. */
export function keptBookmark(): "none" | "old" | "current" {
  try {
    const version = Number(window.localStorage.getItem(seenKey));
    return !version ? "none" : version < markVersion ? "old" : "current";
  } catch { return "none"; }
}

/** Calls back when another tab of this browser brought a tick. */
export function onBookmarkSeen(change: () => void) {
  window.addEventListener("storage", change);
  return () => window.removeEventListener("storage", change);
}
