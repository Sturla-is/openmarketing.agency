/**
 * Settings → Agents: whether agents' commands run in the session sandbox, and the command that changes it on the host.
 * There is no switch here on purpose: turning the sandbox off takes away a protection, so only the host's owner can.
 */

import { CodeBlock } from "@/components/code-block";
import type { SandboxStatus } from "@/lib/sandbox";

const states: Record<SandboxStatus["state"], { label: string; tone?: "good" | "warn"; line: string; does: string; command: string }> = {
  on: { label: "On", tone: "good", line: "Each agent session runs its commands in its own container, away from your keys and OMA’s data.",
    does: "Turn it off", command: "oma sandbox disable" },
  off: { label: "Off", line: "Agents run their commands directly on your server. The sandbox keeps them away from your keys and OMA’s data.",
    does: "Turn it on", command: "oma sandbox enable" },
  unavailable: { label: "Not available", tone: "warn", line: "The sandbox is switched on, but it isn’t running.",
    does: "See what is wrong", command: "oma sandbox status" },
  unknown: { label: "Unknown", tone: "warn", line: "Couldn’t read this setting from the host.", does: "See its state", command: "oma sandbox status" },
};

export function SandboxSettings({ status: { state, reason } }: { status: SandboxStatus }) {
  const { label, tone, line, does, command } = states[state];
  return <section className="hst-card sbs-card" aria-labelledby="sandbox-title">
    <div className="hst-card-top">
      <div>
        <h3 id="sandbox-title">Command sandbox</h3>
        <p>{line}</p>
      </div>
      <em className="hst-tag" data-tone={tone}>{label}</em>
    </div>
    {reason && <p className="sbs-reason"><strong>Why:</strong> {reason}</p>}
    <CodeBlock label={`${does}: run this on the host`} code={command} />
    {(state === "on" || state === "off") && <p className="sbs-reason">Then run <code>oma restart agent</code> there, so OMA uses the change.</p>}
    {state === "unavailable" && <p className="sbs-reason">To restart OMA’s agents, run <code>oma restart agent</code> there.</p>}
  </section>;
}
