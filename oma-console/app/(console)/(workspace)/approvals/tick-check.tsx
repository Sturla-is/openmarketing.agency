/**
 * A site's check that refused OMA's browser. The owner ticks it on the site itself, in their own browser, and their "Send to
 * OMA" bookmark brings the tick. On a page without the box the same bookmark brings the box up. Some checks have no box, so
 * there the press is all. OMA keeps the filled form and sends it.
 */

"use client";

import { useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { ArrowUpRight, LoaderCircle } from "lucide-react";

import { bookmarkName, isPlain, keptBookmark, onBookmarkSeen, onlyPress, pageAfter, siteOf, tickAddress, tickLine, tickOver, type OnSite }
  from "@/lib/publications/send-to-oma";
import type { Tick } from "@/lib/server/agent/agent-ticks";

import { SendToOmaMark } from "./send-to-oma-mark";

const LOOK_MS = 2000;
const unchanging = () => () => {};
/** A phone or tablet: no bookmarks bar, and nothing to drag with. */
const touchOnly = () => window.matchMedia("(pointer: coarse)").matches;

export function TickCheck({ campaignId, taskId, site, onSite, onDone }: {
  campaignId: string; taskId: string; site: string; onSite: OnSite; onDone: (message: string) => void;
}) {
  const router = useRouter();
  const [tick, setTick] = useState<Tick>();
  const [problem, setProblem] = useState("");
  const [again, setAgain] = useState(false);
  const kept = useSyncExternalStore(onBookmarkSeen, keptBookmark, () => "none" as const);
  const phone = useSyncExternalStore(unchanging, touchOnly, () => false);
  const { pages: [page], box, tried, check } = onSite;
  const plain = !box && isPlain(page), other = pageAfter(onSite, page), quiet = onlyPress(check);

  const finish = useEffectEvent((message: string) => {
    onDone(message);
    router.refresh();
  });
  useEffect(() => {
    let stopped = false;
    async function look() {
      if (stopped || document.hidden) return;
      const response = await fetch("/api/ticks", { cache: "no-store" }).catch(() => null);
      const body = await response?.json().catch(() => null);
      if (stopped) return;
      if (!response?.ok || !body) return setProblem(body?.error ?? "Couldn’t reach OMA. It tries again.");
      setProblem("");
      const mine = (body.ticks as Tick[]).find((item) => item.campaign === campaignId && item.task === taskId);
      setTick(mine);
      if (mine && !tickOver(mine)) return;
      stopped = true;
      window.clearInterval(timer);
      finish(mine ? tickLine(mine) : "This check isn’t waiting for you any more.");
    }
    const timer = window.setInterval(look, LOOK_MS);
    void look();
    return () => { stopped = true; window.clearInterval(timer); };
  }, [campaignId, taskId]);

  // OMA loads its own page meanwhile, so the form goes out right after the tick.
  function open() {
    void fetch("/api/ticks", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "open", campaign: campaignId, task: taskId }) }).catch(() => undefined);
  }

  const line = tick ? tickLine(tick) : "";
  const sending = tick?.state === "sending";
  const [title, why] = {
    none: [phone ? `Save “${bookmarkName}” as a bookmark` : "Drag this up to your bookmarks bar", "You do this once. It works on every site."],
    old: [`Swap your “${bookmarkName}” for this one`, "Yours is from an older OMA and can show an empty card. Delete it from your bookmarks, then add this one."],
    current: [`“${bookmarkName}” is in your bookmarks`, "You do this once. It works on every site."],
  }[kept];
  return <section className="tick-check" aria-label={`${quiet ? "One press" : "One tick"} on ${site}`}>
    <ol>
      <li data-done={kept === "current" || undefined}>
        <strong>{title}</strong>
        {kept === "current" && !again ? <button type="button" className="tick-link" onClick={() => setAgain(true)}>Show it again</button>
          : <><p>{why}</p><SendToOmaMark phone={phone} /></>}
      </li>
      <li>
        <strong>Open {site}</strong>
        <a className="cb pri q-cush" href={sending ? undefined : tickAddress(page, check)} target="_blank" rel="noopener noreferrer"
          aria-disabled={sending || undefined} onClick={open}>
          Open the page<ArrowUpRight size={16} strokeWidth={2.4} aria-hidden="true" /></a>
        <p>{siteOf(page) !== site && `Its form is on ${siteOf(page)}, so that site opens. `}
          {!plain ? "If you see an empty form there, leave it: OMA has filled in its own copy."
            : `${new URL(page).pathname === "/" ? "The front page opens" : "A plain text page opens, called robots.txt"}. That’s right: any page of the site will do, and this one never asks you to sign in. OMA has filled in the form already.`}
          {" "}{!tried ? "OMA couldn’t try this page first. If it doesn’t work, OMA says what to do next."
            : quiet ? "OMA tried this page first, and it works." : "OMA tried this page first, and the box came up."}</p>
      </li>
      <li>
        <strong>{quiet ? `Press “${bookmarkName}” there` : box ? `Tick the box, then press “${bookmarkName}”`
          : `Press “${bookmarkName}” there and tick the box`}</strong>
        {check.score && <p>There is nothing to tick. The site only rates the browser, and yours gets a better score than OMA’s. Press
          “{bookmarkName}” in your bookmarks, and OMA sends the form.</p>}
        {quiet && !check.score && <p>There is nothing to tick. The site’s check looks at your browser by itself. Press “{bookmarkName}” in
          your bookmarks, and OMA sends the form. If pictures come up first, pick the right ones.</p>}
        {box && <p>Tick “I’m not a robot” or “Verify you are human” on the page. Then press “{bookmarkName}” in your bookmarks.</p>}
        {!quiet && <p className="tick-none"><b>No CAPTCHA or Turnstile on the page?</b> {!box && "That’s right. "}Press “{bookmarkName}”
          in your bookmarks: the box comes up, and you tick it there.</p>}
        {phone && <p>To press it, type “{bookmarkName}” in the address bar of that page and tap the bookmark that shows up.</p>}
        {!quiet && <>
          <div className="tick-box" aria-hidden="true"><b>Tick this box</b><span><i />Verify you are human</span></div>
          <p>If the box ticks itself, {box ? `just press “${bookmarkName}”` : "there is nothing to click"}. That’s all: OMA sends the form.</p>
        </>}
        {other && <a className="tick-link" href={other} target="_blank" rel="noopener noreferrer" onClick={open}>
          Pressed it and {quiet ? "OMA got nothing" : "still no box"}? Try another page of {siteOf(other)}</a>}
      </li>
    </ol>
    {line && <p role="status" className="tick-line">
      {tick?.state !== "waiting" && tick?.state !== "ready" && <LoaderCircle size={16} className="spin" aria-hidden="true" />}{line}</p>}
    {problem && <p role="alert" className="ds-problem">{problem}</p>}
  </section>;
}
