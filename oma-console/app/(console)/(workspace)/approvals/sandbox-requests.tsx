/**
 * What agents ask from inside the session sandbox, at the top of Approvals: a risky change to a campaign, or a change to
 * the host that Maintenance wants. Each says who asks, what will happen, what is lost and until when it can be answered.
 * One that can't be undone asks for the campaign's or app's name first. Without requests, nothing is drawn.
 */

"use client";

import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { TriangleAlert } from "lucide-react";

import { CrewAvatar, Cushion, HarborDialog } from "@/components/design-system";
import { useNow } from "@/components/shared/use-now";
import { agentDisplayName, agentRole } from "@/lib/campaigns/agent-name";
import { confirmWord, expired, type SandboxApproval, type SandboxApprovals, type SandboxState } from "@/lib/sandbox/sandbox-approvals";
import { answerSandboxRequest, readSandboxRequests, requestKey } from "@/lib/sandbox/sandbox-approvals-client";
import { stillStarting } from "@/lib/desktop/plain-words";

const stateWords: Record<SandboxState, [label: string, tone?: "good" | "busy" | "warn"]> = {
  pending: ["Needs your answer", "warn"],
  running: ["Running", "busy"],
  done: ["Done", "good"],
  failed: ["Didn’t work", "warn"],
  refused: ["Refused"],
  expired: ["Expired"],
  unknown: ["Check it yourself", "warn"],
};
const stateNotes: Partial<Record<SandboxState, string>> = {
  running: "You approved this. OMA is doing it now.",
  done: "You approved this, and it’s done.",
  failed: "You approved this, but it didn’t work.",
  refused: "You refused this. Nothing changed.",
  expired: "This wasn’t answered, so nothing changed. The agent can ask again.",
  unknown: "OMA stopped while this was running, so it may or may not have happened. Check before the agent asks again.",
};

export function timeLeft(expiresAt: string, now: number) {
  const minutes = Math.floor((Date.parse(expiresAt) - now) / 60_000);
  if (minutes < 1) return "less than a minute";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours} ${hours === 1 ? "hour" : "hours"}` : `${Math.floor(hours / 24)} days`;
}

/** The state to show: a request nobody answered in time is over, even before its service says so. */
const stateAt = (item: SandboxApproval, now: number | null): SandboxState =>
  item.state === "pending" && now !== null && expired(item, now) ? "expired" : item.state;

/** Keeps the page's requests up to date: every few seconds while one runs, more slowly while one waits, else not at all. */
export function useSandboxRequests(initial: SandboxApprovals) {
  const now = useNow();
  const [seen, setSeen] = useState(initial);
  const [requests, setRequests] = useState(initial);
  if (seen !== initial) {
    setSeen(initial);
    setRequests(initial);
  }
  const latest = useRef(0);
  const reload = useCallback(async () => {
    const turn = ++latest.current;
    const next = await readSandboxRequests();
    // Answers can arrive out of order; only the last question's counts.
    if (next && turn === latest.current) setRequests(next);
    return next;
  }, []);
  const states = requests.items.map((item) => stateAt(item, now));
  const every = states.includes("running") ? 3_000 : states.includes("pending") ? 20_000 : 0;
  useEffect(() => {
    if (!every) return;
    const look = () => { if (document.visibilityState === "visible") void reload(); };
    const timer = window.setInterval(look, every);
    document.addEventListener("visibilitychange", look);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", look);
    };
  }, [every, reload]);
  return { requests, now, reload, open: every > 0 };
}

/** What the request does, step by step or as the exact command, under a warning when there is no way back. */
function Points({ item }: { item: SandboxApproval }) {
  const id = useId();
  const List = item.source === "host" ? "ol" : "ul";
  return <>
    {item.irreversible && <p className="sbx-final"><TriangleAlert size={16} strokeWidth={2.2} aria-hidden="true" />
      <span><strong>This can’t be undone.</strong> Read what is lost before you approve.</span></p>}
    {item.details.length > 0 && <div className="sbx-points">
      <h4 id={id}>{item.source === "host" ? "What will happen" : "The exact request"}</h4>
      <List aria-labelledby={id}>{item.details.map((line, index) => <li key={index}>{line}</li>)}</List>
    </div>}
  </>;
}

/** The second step before something that can't be undone: the person types which campaign or app it is. */
export function ConfirmRequest({ item, busy, onClose, onConfirm }: {
  item: SandboxApproval; busy: boolean; onClose: () => void; onConfirm: (word: string) => void;
}) {
  const id = useId();
  const [typed, setTyped] = useState("");
  const word = confirmWord(item);
  const matches = typed.trim() === word;
  function submit(event: FormEvent) {
    event.preventDefault();
    if (matches && !busy) onConfirm(word);
  }
  return <HarborDialog title="Approve this for good?" description={item.summary} busy={busy} onClose={onClose}>
    <form onSubmit={submit} className="ds-group">
      <Points item={item} />
      <div className="ds-field">
        <label htmlFor={id}>To approve, type <b className="sbx-word">{word}</b></label>
        <input id={id} className="ds-input sbx-input" value={typed} onChange={(event) => setTyped(event.target.value)} disabled={busy}
          autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} />
      </div>
      <div className="ds-dialog-foot">
        <Cushion type="button" size="control" onClick={onClose} disabled={busy}>Cancel</Cushion>
        <Cushion type="submit" size="control" tone="peach" disabled={!matches || busy}>{busy ? "Approving…" : "Approve"}</Cushion>
      </div>
    </form>
  </HarborDialog>;
}

function RequestCard({ item, now, campaignName, reload, onGone }: {
  item: SandboxApproval; now: number | null; campaignName?: string; reload: () => Promise<SandboxApprovals | null>;
  /** The request left the list, so this card can't say what went wrong. */
  onGone: (message: string) => void;
}) {
  const id = useId();
  const title = useRef<HTMLHeadingElement>(null);
  const [busy, setBusy] = useState<"approve" | "refuse">();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string>();
  const state = stateAt(item, now);
  const [label, tone] = stateWords[state];
  const agent = agentDisplayName({ id: item.agent, name: item.agent });
  const about = item.source === "host" ? "Your server" : campaignName ?? item.target;

  async function answer(approve: boolean, word?: string) {
    if (busy) return;
    setBusy(approve ? "approve" : "refuse");
    setError(undefined);
    const outcome = await answerSandboxRequest(item, approve, word);
    // Whatever came back, the service knows best where the request stands now.
    const next = await reload();
    if (outcome?.error && next && !next.items.some((other) => requestKey(other) === requestKey(item))) return onGone(outcome.error);
    setBusy(undefined);
    if (!outcome) return;
    setConfirming(false);
    setError(outcome.error);
    // The buttons may be gone, so keep the keyboard on this card.
    title.current?.focus();
  }

  return <li className="sbx-card" aria-labelledby={id}>
    <div className="sbx-top">
      <CrewAvatar role={agentRole(item.agent)} size={32} title={agent} />
      <p><strong>{agent}</strong> asks{about && <span>{about}</span>}</p>
      <span className="ds-status" data-tone={tone}><i aria-hidden="true" />{label}</span>
    </div>
    <h3 id={id} ref={title} tabIndex={-1}>{item.summary}</h3>
    {(state === "pending" || state === "running") && <Points item={item} />}
    <p className="sbx-note" role="status">{state !== "pending" ? stateNotes[state]
      : now !== null && `You can answer for another ${timeLeft(item.expiresAt, now)}. After that, nothing happens.`}</p>
    {item.result && state !== "pending" && state !== "refused" && <pre className="sbx-result" tabIndex={0} role="group" aria-label="Result">{item.result}</pre>}
    {error && <p className="ds-problem" role="alert">{error}</p>}
    {state === "pending" && <div className="sbx-acts">
      <Cushion type="button" size="control" disabled={Boolean(busy)} aria-describedby={id} onClick={() => answer(false)}>
        {busy === "refuse" ? "Refusing…" : "Refuse"}</Cushion>
      <Cushion type="button" size="control" tone="navy" disabled={Boolean(busy)} aria-describedby={id}
        onClick={() => item.irreversible ? setConfirming(true) : answer(true)}>
        {busy === "approve" ? "Approving…" : item.irreversible ? "Approve…" : "Approve"}</Cushion>
    </div>}
    {confirming && state === "pending" && <ConfirmRequest item={item} busy={busy === "approve"} onClose={() => setConfirming(false)}
      onConfirm={(word) => answer(true, word)} />}
  </li>;
}

export function SandboxRequests({ requests, now, reload, campaigns }: Omit<ReturnType<typeof useSandboxRequests>, "open"> & {
  campaigns: { id: string; name: string }[];
}) {
  const id = useId();
  const [gone, setGone] = useState<string>();
  const { items } = requests;
  // The page says once that OMA is still starting.
  const errors = (gone ? [gone, ...requests.errors] : requests.errors).filter((line) => line !== stillStarting);
  if (!items.length && !errors.length) return null;
  const open = items.filter((item) => ["pending", "running"].includes(stateAt(item, now))).length;
  return <section className="sbx" aria-labelledby={id}>
    <h2 id={id}>Your agents ask{open > 0 && <em>{open}</em>}</h2>
    <p>These changes wait until you say yes.</p>
    {errors.map((line) => <p key={line} className="ds-problem" role="alert">{line}</p>)}
    {items.length > 0 && <ul role="list">{items.map((item) => <RequestCard key={requestKey(item)} item={item} now={now} reload={reload} onGone={setGone}
      campaignName={campaigns.find((campaign) => campaign.id === item.target)?.name} />)}</ul>}
  </section>;
}
