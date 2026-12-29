/**
 * "Send to OMA", the bookmark an owner presses on a site whose check refuses OMA's browser. It shows the site's own check
 * in the middle of the site's own page, and once the owner has ticked it, opens OMA with the one-time code. Nothing else
 * leaves the page.
 *
 * The page is opened with what the bookmark needs behind its "#" (`tickAddress`), a part browsers never send to the site.
 * The bookmark is the same for every site, so an owner adds it once per browser.
 */

import type { Tick } from "@/lib/server/agent/agent-ticks";

export const bookmarkName = "Send to OMA";
/** Where the bookmark brings a code, behind the "#" as well: it reaches OMA only in the request the page then makes. */
export const tickPath = "/tick";
/** Raised whenever the bookmark's code below changes: a browser keeps the code it was given, so its owner has to add the new one. */
const markVersion = 2;

export type SiteCheck = {
  kind: "turnstile" | "recaptcha" | "hcaptcha";
  sitekey: string; action: string; cdata: string; enterprise: boolean; invisible: boolean;
};

/** The site's page, opened so that the bookmark can show its check there. */
export function tickAddress(url: string, { kind, sitekey, action, cdata, enterprise, invisible }: SiteCheck) {
  const address = new URL(url);
  address.hash = `oma=${encodeURIComponent(JSON.stringify([kind, sitekey, action, cdata, enterprise, invisible]))}`;
  return address.href;
}

/** A page of the same site with nothing on it, for a site that drops the "#" part or lays something over the check. */
const plainPath = "/robots.txt";
export const plainPage = (url: string) => new URL(plainPath, url).href;

/** What the owner opens from the card: the form's own page when it shows them the box, or else the site's plain page. */
export const firstPage = ({ url, check }: Pick<Tick, "url" | "check">, ownPage: boolean) => tickAddress(ownPage ? url : plainPage(url), check);

/** The check a bookmark was meant for that found no box: the one on that site, or else the one the owner just opened. A site
 * that sends their browser to its sign-in drops the "#" part, and its sign-in can be on another name. */
export const meantTick = <Own extends Pick<Tick, "site" | "state">>(ticks: Own[], page: string) =>
  ticks.find((tick) => tick.site === siteOf(page) && !tickOver(tick)) ?? ticks.find(({ state }) => state === "opening" || state === "ready");

/** Where to press the bookmark next, when `page` had no box: the site's plain page, or its own when that was the plain one. */
export const otherPage = ({ url, check }: Pick<Tick, "url" | "check">, page: string) =>
  tickAddress(page === plainPage(url) ? url : plainPage(url), check);

// Text, because it runs in the site's page, where nothing can be imported. Lines are joined before use, so every statement
// ends with its semicolon and there are no comments inside:
// - OMA takes the site's place in the tab, because browsers let a tab with nothing to go back to close itself;
// - a box ticked on the page itself is taken as it is, and without either OMA says what to do next;
// - a site's own open dialog would keep clicks from everything else, so it is closed;
// - hCaptcha draws only inside the page's body, so for it the card hangs there;
// - a site can keep the check off its plain page, which has no box of its own: OMA hears that and opens the next page;
// - the card says that its box is loading, because an empty card looks broken;
// - the puzzle pictures of reCAPTCHA and hCaptcha open beside the box at z-index 2000000000 and up, so this stays below.
const source = String.raw`(() => {
  const names = { turnstile: 'cf-turnstile-response', recaptcha: 'g-recaptcha-response', hcaptcha: 'h-captcha-response' };
  const send = (codes) => { location.replace(__OMA__ + '#' + encodeURIComponent(JSON.stringify({ page: location.origin + location.pathname, codes, mark: ${markVersion} }))); };
  const codes = {};
  for (const name in names) {
    const ticked = [...document.querySelectorAll('[name^="' + names[name] + '"],[id^="' + names[name] + '"]')].find((field) => field.value);
    if (ticked) codes[name] = ticked.value;
  }
  let ask = null;
  try { if (location.hash.startsWith('#oma=')) ask = JSON.parse(decodeURIComponent(location.hash.slice(5))); } catch { ask = null; }
  if (!ask || codes[ask[0]]) { send(codes); return; }
  const [kind, sitekey, action, cData, enterprise, invisible] = ask;
  document.getElementById('oma-tick')?.remove();
  for (const open of document.querySelectorAll('dialog[open]')) open.close();
  const make = (parent, tag, css, text) => { const el = document.createElement(tag); el.style.cssText = css; if (text) el.textContent = text; parent.append(el); return el; };
  const back = make(kind === 'hcaptcha' ? document.body : document.documentElement, 'div', 'position:fixed;inset:0;z-index:1999999999;display:grid;place-items:center;background:rgba(10,37,48,.6);font:16px/1.5 system-ui,sans-serif');
  back.id = 'oma-tick';
  const card = make(back, 'div', 'box-sizing:border-box;width:min(360px,96vw);padding:24px 20px;border-radius:18px;background:#fff;color:#14232e;text-align:left');
  make(card, 'div', 'font-size:20px;font-weight:700', 'Tick this box');
  const say = make(card, 'div', 'margin:4px 0 16px', 'OMA gets your tick and sends the form.');
  const loading = make(card, 'div', 'min-height:66px;color:#5b6a72', 'The box is loading…');
  const place = make(card, 'div', '');
  const close = make(card, 'button', 'margin-top:16px;padding:0;border:0;background:none;color:#5b6a72;font:inherit;text-decoration:underline;cursor:pointer', 'Close');
  close.onclick = () => { back.remove(); };
  const library = () => kind === 'turnstile' ? window.turnstile : kind === 'hcaptcha' ? window.hcaptcha : enterprise ? window.grecaptcha?.enterprise : window.grecaptcha;
  const draw = () => {
    const checks = library();
    if (!checks?.render) return false;
    const options = { sitekey, callback: (code) => { say.textContent = 'Got it. Opening OMA…'; send({ [kind]: code }); } };
    if (kind === 'turnstile') { if (action) options.action = action; if (cData) options.cData = cData; }
    else if (invisible) options.size = 'invisible';
    try {
      const widget = checks.render(place, options);
      if (widget === undefined) return false;
      loading.remove();
      if (options.size) checks.execute(widget);
      return true;
    } catch { return false; }
  };
  if (draw()) return;
  const failed = () => {
    if (location.pathname === '${plainPath}') { send({}); return; }
    loading.remove();
    say.textContent = 'This page does not let its check show here. Close this, tick the box on the page itself, then press Send to OMA again.';
  };
  const script = document.createElement('script');
  script.src = { turnstile: 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit', hcaptcha: 'https://js.hcaptcha.com/1/api.js?render=explicit', recaptcha: 'https://www.google.com/recaptcha/' + (enterprise ? 'enterprise' : 'api') + '.js?render=explicit' }[kind];
  let looks = 0;
  const look = setInterval(() => { looks += 1; if (draw()) clearInterval(look); else if (looks > 60) { clearInterval(look); failed(); } }, 250);
  script.onerror = () => { clearInterval(look); failed(); };
  document.documentElement.append(script);
})()`;

/** The bookmark's address, for the Console the owner has open now. */
export function sendToOma(origin: string) {
  const text = source.replace(/\n\s*/g, " ").replace("__OMA__", () => JSON.stringify(origin + tickPath));
  return `javascript:${encodeURIComponent(text)}`;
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
  if (state === "opening") return "OMA is getting its page ready. You can tick the box meanwhile.";
  if (state === "ready") return "OMA’s page is ready and waits for your tick.";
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
