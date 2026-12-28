/**
 * Settings → Agents: whether agents' commands run in the session sandbox, and the owner's switch for it. The host checks and
 * downloads what it needs and restarts the agents, so the card keeps asking until that is done. Where the Console may not
 * switch it, the card shows the command for the host instead.
 */

"use client";

import { useEffect, useState } from "react";
import { LoaderCircle } from "lucide-react";

import { CodeBlock } from "@/components/shared/code-block";
import { Cushion } from "@/components/design-system";
import { fetchSandbox, isSwitching, type SandboxStatus } from "@/lib/sandbox/sandbox";

const askEvery = 2_000;
const quietFor = 5 * 60_000;
const states: Record<SandboxStatus["state"], { label: string; tone?: "good" | "warn"; line: string; does: string; command: string }> = {
  on: { label: "On", tone: "good", line: "Each agent session runs its commands in its own container, away from your keys and OMA’s data.",
    does: "Turn it off", command: "oma sandbox disable" },
  off: { label: "Off", line: "Agents run their commands directly on your server. The sandbox keeps them away from your keys and OMA’s data.",
    does: "Turn it on", command: "oma sandbox enable" },
  unavailable: { label: "Not available", tone: "warn", line: "The sandbox is switched on, but it isn’t running.",
    does: "See what is wrong", command: "oma sandbox status" },
  unknown: { label: "Unknown", tone: "warn", line: "Couldn’t read this setting from the host.", does: "See its state", command: "oma sandbox status" },
};

export function SandboxSettings({ status: initial }: { status: SandboxStatus }) {
  const [status, setStatus] = useState(initial);
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [quiet, setQuiet] = useState(false);
  const { state, reason, operation } = status;
  const { label, tone, line, does, command } = states[state];
  const enabled = state === "on" || state === "unavailable";
  const working = isSwitching(status);
  const editable = status.editable === true && state !== "unknown";

  useEffect(() => {
    if (!working) return;
    let stale = false, asking = false, answered = Date.now();
    const timer = window.setInterval(async () => {
      if (asking) return;
      asking = true;
      const answer = await fetchSandbox();
      asking = false;
      if (stale) return;
      if (answer.signedOut) { window.location.reload(); return; } // Loads the sign-in page, which comes back here.
      // The host answers nothing while the agents restart.
      if (!answer.status) { if (Date.now() - answered > quietFor) setQuiet(true); return; }
      answered = Date.now();
      setQuiet(false);
      setStatus(answer.status);
    }, askEvery);
    return () => { stale = true; window.clearInterval(timer); };
  }, [working]);

  async function change() {
    if (pending) return;
    setPending(true);
    setError(undefined);
    const answer = await fetchSandbox(!enabled);
    setPending(false);
    setConfirming(false);
    if (answer.status) setStatus(answer.status);
    else setError(answer.error ?? "The host didn’t answer. Try again.");
  }

  // A later change on the host answers an old failure.
  const failed = operation?.state === "failed" && operation.enabled !== enabled;
  return <section className="hst-card sbs-card" aria-labelledby="sandbox-title">
    <div className="hst-card-top">
      <div>
        <h3 id="sandbox-title">Command sandbox</h3>
        <p>{line}</p>
      </div>
      <div className="sbs-switch">
        <em className="hst-tag" data-tone={tone}>{label}</em>
        {editable && <button type="button" role="switch" className="agt-switch" aria-checked={working ? operation!.enabled : enabled}
          aria-labelledby="sandbox-title" disabled={working || pending || confirming} onClick={() => { setError(undefined); setConfirming(true); }} />}
      </div>
    </div>
    {reason && !working && <p className="sbs-reason"><strong>Why:</strong> {reason}</p>}

    {confirming && <div className="sbs-confirm" role="group" aria-label={enabled ? "Turn off the sandbox" : "Turn on the sandbox"}>
      <p>{enabled
        ? "Your agents’ commands will run directly on your server again, where they can read your keys and OMA’s data."
        : "OMA first checks your server and downloads about 500 MB if it needs to. Your agents keep working until that is done."}
      {" "}Then your agents restart, and work they have in progress stops.</p>
      <div className="ds-row">
        <Cushion type="button" tone="navy" size="control" disabled={pending} onClick={change}>{pending ? "Starting…" : enabled ? "Turn off" : "Turn on"}</Cushion>
        <Cushion type="button" size="control" disabled={pending} onClick={() => setConfirming(false)}>Cancel</Cushion>
      </div>
    </div>}
    {working && <p className="sbs-progress" role="status">
      <LoaderCircle size={16} aria-hidden="true" />
      <span>{operation!.stage === "checking" ? "Checking your server and getting what the sandbox needs. This can take a few minutes. Your agents keep working."
        : `Restarting your agents with the sandbox ${operation!.enabled ? "on" : "off"}. This page updates by itself.`}</span>
    </p>}
    {working && quiet && <p className="sbs-problem" role="alert">The host hasn’t answered for a few minutes. Run <code>oma status</code> on the host.</p>}
    {failed && <p className="sbs-problem" role="alert"><strong>Couldn’t turn it {operation.enabled ? "on" : "off"}.</strong> {operation.message}</p>}
    {operation?.state === "done" && operation.enabled === enabled && operation.message && <p className="sbs-reason" role="status">{operation.message}</p>}
    {error && <p className="sbs-problem" role="alert">{error}</p>}

    {!editable && <>
      <CodeBlock label={`${does}: run this on the host`} code={command} />
      {(state === "on" || state === "off") && <p className="sbs-reason">Then run <code>oma restart agent</code> there, so OMA uses the change.</p>}
    </>}
    {state === "unavailable" && !working && <p className="sbs-reason">To restart OMA’s agents, run <code>oma restart agent</code> on the host.</p>}
  </section>;
}
