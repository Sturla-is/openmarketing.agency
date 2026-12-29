/** Gives OMA the code that "Send to OMA" brought, then says how it went until the form is out. */

"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { LoaderCircle } from "lucide-react";

import { Cushion } from "@/components/design-system";
import { bookmarkName, broughtTick, meantTick, otherPage, rememberBookmark, tickLine, tickOver, type BroughtTick }
  from "@/lib/publications/send-to-oma";
import type { Tick } from "@/lib/server/agent/agent-ticks";

const LOOK_MS = 1500;

/** Why there is no tick: in words, and with what helps next. */
type Problem = { text: string; signIn?: boolean; other?: string };

async function readTicks(): Promise<Tick[]> {
  const response = await fetch("/api/ticks", { cache: "no-store" }).catch(() => null);
  const body = response?.ok ? await response.json().catch(() => null) : null;
  return body?.ticks ?? [];
}

async function send(brought: BroughtTick): Promise<Tick | Problem> {
  const response = await fetch("/api/ticks", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "code", ...brought }) }).catch(() => null);
  const body = await response?.json().catch(() => null);
  if (response?.ok && body?.tick) return body.tick;
  const text = body?.error ?? "Couldn’t reach OMA. Go back to the site and press the bookmark again.";
  if (response?.status === 401) return { text, signIn: true };
  // Pressed without a tick: the page had no box, and the site dropped what the bookmark needs to show it. Another page helps.
  const meant = Object.keys(brought.codes).length ? undefined : meantTick(await readTicks(), brought.page);
  return meant ? { text: `That page had no box to tick. Open the next one and press “${bookmarkName}” there: the box shows up.`,
    other: otherPage(meant, brought.page) } : { text };
}

const titles: Record<Tick["state"], string> = {
  waiting: "Not sent yet", opening: "Got your tick", ready: "Got your tick", sending: "Got your tick",
  sent: "Done", refused: "The site asked again", again: "OMA asks you once more",
};

/** 3, 2, 1, and this tab closes. A browser can refuse that for a tab it didn't open from a link: then the owner closes it. */
function ClosesItself() {
  const [left, setLeft] = useState(3);
  useEffect(() => {
    if (!left) return;
    const timer = window.setTimeout(() => {
      if (left === 1) window.close();
      setLeft(left - 1);
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [left]);
  return <p aria-live="off">{left ? `This tab closes in ${left}…` : "You can close this tab."}</p>;
}

export function TickArrival() {
  const [tick, setTick] = useState<Tick>();
  const [problem, setProblem] = useState<Problem>();
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return; // a code works once, and in development effects run twice
    started.current = true;
    const brought = broughtTick(window.location.hash);
    // The code leaves the address, so the browser's history doesn't keep it.
    window.history.replaceState(null, "", window.location.pathname);
    void (async () => {
      if (!brought) return setProblem({ text: `Open the site from its card in Approvals, then press “${bookmarkName}” there.` });
      rememberBookmark();
      const outcome = await send(brought);
      if ("state" in outcome) setTick(outcome);
      else setProblem(outcome);
    })();
  }, []);

  const busy = !problem && (!tick || tick.state === "sending");
  useEffect(() => {
    if (tick?.state !== "sending") return;
    const timer = window.setTimeout(async () => {
      const now = (await readTicks()).find((item) => item.campaign === tick.campaign && item.task === tick.task
        && item.asked_at === tick.asked_at);
      setTick(now ?? { ...tick }); // a look that failed is taken again
    }, LOOK_MS);
    return () => window.clearTimeout(timer);
  }, [tick]);

  return <div className="tick-arrival" role="status">
    <h1>{problem ? "No tick yet" : tick ? titles[tick.state] : "Got your tick"}
      {busy && <LoaderCircle size={22} className="spin" aria-hidden="true" />}</h1>
    <p>{problem?.text ?? (tick ? tickLine(tick) : "Bringing it to OMA…")}
      {tick && tickOver(tick) && tick.state !== "sent" && " You can close this tab."}</p>
    {tick?.state === "sent" && <ClosesItself />}
    {!busy && <div className="tick-ways">
      {problem?.other && <Cushion asChild tone="coal" size="sm"><a href={problem.other}>Open the next page</a></Cushion>}
      {problem?.signIn && <Cushion asChild tone="coal" size="sm"><Link href="/login">Sign in</Link></Cushion>}
      {problem?.other || problem?.signIn ? <Link href="/approvals">Approvals</Link>
        : <Cushion asChild tone="coal" size="sm"><Link href="/approvals">Back to Approvals</Link></Cushion>}
    </div>}
  </div>;
}
