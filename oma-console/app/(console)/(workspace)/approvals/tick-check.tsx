/**
 * A site's check that refused OMA's browser. The owner ticks it on the site itself, in their own browser: open the page,
 * press "Send to OMA", tick. OMA keeps the filled form and sends it with their tick.
 */

"use client";

import { useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { ArrowUpRight, LoaderCircle } from "lucide-react";

import { bookmarkName, keptBookmark, onBookmarkSeen, plainPage, siteOf, tickAddress, tickLine, tickOver } from "@/lib/publications/send-to-oma";
import type { Tick } from "@/lib/server/agent/agent-ticks";

import { SendToOmaMark } from "./send-to-oma-mark";

const LOOK_MS = 2000;
const unchanging = () => () => {};
/** A phone or tablet: no bookmarks bar, and nothing to drag with. */
const touchOnly = () => window.matchMedia("(pointer: coarse)").matches;

export function TickCheck({ campaignId, taskId, url, onDone }: {
  campaignId: string; taskId: string; url: string; onDone: (message: string) => void;
}) {
  const router = useRouter();
  const [tick, setTick] = useState<Tick>();
  const [problem, setProblem] = useState("");
  const [again, setAgain] = useState(false);
  const kept = useSyncExternalStore(onBookmarkSeen, keptBookmark, () => "none" as const);
  const phone = useSyncExternalStore(unchanging, touchOnly, () => false);
  const site = siteOf(url);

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
  // The plain page first: OMA is signed in on the site and the owner's browser usually isn't, so the site's own page could
  // send them to its sign-in, which has no check to show.
  const page = tick && tick.state !== "sending" ? tickAddress(plainPage(tick.url), tick.check) : undefined;
  const [title, why] = {
    none: [phone ? `Save “${bookmarkName}” as a bookmark` : "Drag this up to your bookmarks bar", "You do this once. It works on every site."],
    old: [`Swap your “${bookmarkName}” for this one`, "Yours is from an older OMA and can show an empty card. Delete it from your bookmarks, then add this one."],
    current: [`“${bookmarkName}” is in your bookmarks`, "You do this once. It works on every site."],
  }[kept];
  return <section className="tick-check" aria-label={`One tick on ${site}`}>
    <ol>
      <li data-done={kept === "current" || undefined}>
        <strong>{title}</strong>
        {kept === "current" && !again ? <button type="button" className="tick-link" onClick={() => setAgain(true)}>Show it again</button>
          : <><p>{why}</p><SendToOmaMark phone={phone} /></>}
      </li>
      <li>
        <strong>Open {site}</strong>
        <a className="cb pri q-cush" href={page} target="_blank" rel="noopener noreferrer" aria-disabled={!page || undefined} onClick={open}>
          Open the page<ArrowUpRight size={16} strokeWidth={2.4} aria-hidden="true" /></a>
        <p>A plain text page opens, called robots.txt. That’s right: a tick only counts on the site’s own address, and there
          nothing covers the box. OMA has filled in the form already.</p>
      </li>
      <li>
        <strong>Press “{bookmarkName}” there and tick the box</strong>
        {phone && <p>To press it, type “{bookmarkName}” in the address bar of that page and tap the bookmark that shows up.</p>}
        <p>There is no box until you press “{bookmarkName}”. Then the site’s own box comes up.</p>
        <div className="tick-box" aria-hidden="true"><b>Tick this box</b><span><i />Verify you are human</span></div>
        <p>If the box ticks itself, there is nothing to click. That’s all: OMA sends the form.</p>
        {tick && <a className="tick-link" href={tickAddress(tick.url, tick.check)} target="_blank" rel="noopener noreferrer"
          onClick={open}>Pressed it and still no box? Try the full page of {site}</a>}
      </li>
    </ol>
    {line && <p role="status" className="tick-line">
      {tick?.state !== "waiting" && tick?.state !== "ready" && <LoaderCircle size={16} className="spin" aria-hidden="true" />}{line}</p>}
    {problem && <p role="alert" className="ds-problem">{problem}</p>}
  </section>;
}
