/**
 * Connections → External MCP: outside services your agents can use, drawn as sockets round OMA's face. A plugged-in
 * service shows whether it works; hovering it tells more, and an empty socket (or "Add a service") opens the form.
 * Opened from a campaign's tool (`setup`), it connects that one: the form comes filled in, then the campaign uses it.
 */

"use client";

import * as Dialog from "@radix-ui/react-dialog";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useEffectEvent, useId, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";

import type { saveCampaignIntegrationConnectionAction } from "@/app/actions/workspace";
import { emptyTilesBut, mapMiddle } from "@/components/channels/channels-settings";
import { objects } from "@/components/design-system";
import { SettingsPage } from "@/components/settings/settings-navigation";
import { StillStarting } from "@/components/shell/still-starting";
import { stillStarting } from "@/lib/desktop/plain-words";
import type { ExternalMcpFlow, ExternalMcps } from "@/lib/server/settings/external-mcp-http";
import type { ExternalMcpSetup, ExternalMcpSetupResult } from "@/lib/server/settings/external-mcp-setup";
import { endpointAt, externalMcpSetupPath, signedInToMcp } from "@/lib/settings/external-mcp";
import "./external-mcp-manager.css";
import { Bone, Busy } from "@/components/shared/skeleton-parts";
import { MapBones } from "@/components/shell/page-skeletons";

type Endpoint = ExternalMcps["endpoints"][number];
type Tone = "good" | "warn" | "plain";
const api = "/api/external-mcps";
// The authorization leaves the page; this remembers which flow to finish when the provider sends the owner back.
const pendingFlowKey = "oma-external-mcp-oauth";
const returnCopy: Record<string, string> = {
  denied: "Authorization was declined at the provider.",
  expired: "This authorization expired. Start again.",
  invalid: "The provider returned an invalid authorization response. Start again.",
  "signed-out": "Sign in to Console, then authorize the endpoint again.",
};

/** Sockets on the map, in the order services fill them: the four corners round OMA first, then the ring beyond. */
const sockets: [number, number][] = [
  [219.5, 158], [531.5, 158], [219.5, 314], [531.5, 314], [141.5, 236], [609.5, 236], [375.5, 80], [375.5, 392],
];

/** The sockets straight above and below OMA have their name beside them: under them are their line and the map's end. */
const beside = ([left]: [number, number]) => left === 375.5;

async function registry(signal?: AbortSignal, body?: object): Promise<ExternalMcps> {
  const response = await fetch(api, { cache: "no-store", signal, ...(body && {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }) });
  const result = await response.json();
  if (!response.ok) throw new Error(typeof result.error === "string" ? result.error : "Couldn’t update the External MCP registry.");
  return result;
}

/** A service's state in a word or two, and its tone. */
function state(entry: Endpoint): { label: string; tone: Tone } {
  if (entry.auth === "oauth" && !entry.authorized) return { label: "Needs sign-in", tone: "warn" };
  if (entry.status === "ready") return { label: "Connected", tone: "good" };
  if (entry.status === "failed") return { label: "Test failed", tone: "warn" };
  return { label: "Not tested", tone: "plain" };
}

function tools(count: number | null | undefined) {
  return count ? `${count} ${count === 1 ? "tool" : "tools"}` : "Its tools";
}

/** What a service's card says under its name. */
function stateLine(entry: Endpoint) {
  if (entry.auth === "oauth" && !entry.authorized) return "Sign in with the service to give it to your default agent.";
  if (entry.status === "ready") return `${tools(entry.tool_count)}. Your default agent has it. Add it to campaigns from their Tools.`;
  if (entry.status === "failed") return "The last test failed. Check the address, how it signs in, and that it speaks Streamable HTTP.";
  return "Your default agent has it. Test it to list its tools.";
}

function authentication(entry: Endpoint) {
  if (entry.auth === "oauth") return entry.authorized ? "Signed in with OAuth" : "OAuth sign-in needed";
  return entry.has_headers ? "Headers saved" : "No key or headers";
}

/** The round badge on a tile's corner: a tick once it works, a plus on an empty socket, a bang when it needs you. */
function Badge({ tone }: { tone: Tone | "add" }) {
  return (
    <svg className="mcp-badge" width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <rect x="1" y="1" width="18" height="18" rx="9" fill={tone === "good" ? "#3F9A5C" : tone === "warn" ? "#D9A12B" : "#B9BFC4"} stroke="#fff" strokeWidth="2" />
      {tone === "good" && <path d="M6.3 10.3L8.8 12.6L13.8 7.4" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />}
      {tone === "add" && <path d="M10 6.6V13.4M6.6 10H13.4" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" />}
      {tone === "warn" && <path d="M10 6.2V10.8M10 13.6V13.7" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" />}
      {tone === "plain" && <circle cx="10" cy="10" r="1.6" fill="#fff" />}
    </svg>
  );
}

function Pill({ entry }: { entry: Endpoint }) {
  const { label, tone } = state(entry);
  return <em className="mcp-state" data-tone={tone}>{label}</em>;
}

/* eslint-disable @next/next/no-img-element -- small glyphs from the design system */
function ServiceTile({ entry, at, busy, onManage, onTest, onAuthorize }: {
  entry: Endpoint; at: [number, number]; busy: boolean;
  onManage: () => void; onTest: () => void; onAuthorize: () => void;
}) {
  const card = useId();
  const { label, tone } = state(entry);
  const signIn = entry.auth === "oauth" && !entry.authorized;
  return (
    <div className="chn-slot mcp-slot" data-tone={tone} style={{ left: at[0], top: at[1] }}>
      <button type="button" className="chn-tile" aria-label={`${entry.name}: ${label}`} aria-describedby={card} onClick={onManage}>
        <span className="mcp-face"><img src="/design-system/mcp/chart.svg" alt="" /><Badge tone={tone} /></span>
        <span className="chn-under" data-side={beside(at) || undefined}><strong>{entry.name}</strong></span>
      </button>
      <div className="mcp-pop" id={card}>
        <div className="mcp-pop-top"><strong>{entry.name}</strong><Pill entry={entry} /></div>
        <p>{stateLine(entry)}</p>
        <div className="mcp-pop-actions">
          {signIn && <button type="button" className="chn-xs" data-kind="primary" tabIndex={-1} disabled={busy} onClick={onAuthorize}>Sign in</button>}
          <button type="button" className="chn-xs" tabIndex={-1} onClick={onManage}>Manage</button>
          {!signIn && <button type="button" className="mcp-outline" tabIndex={-1} disabled={busy} onClick={onTest}>Test it</button>}
        </div>
      </div>
    </div>
  );
}

function EmptySocket({ at, onAdd }: { at: [number, number]; onAdd: () => void }) {
  return (
    <div className="chn-slot mcp-slot" data-empty="" style={{ left: at[0], top: at[1] }}>
      <button type="button" className="chn-tile" onClick={onAdd}>
        <span className="mcp-face"><img src="/design-system/mcp/plug.svg" alt="" /><Badge tone="add" /></span>
        <span className="chn-under" data-side={beside(at) || undefined}><span>Add a service</span></span>
      </button>
    </div>
  );
}

/** The map: OMA's face in the middle and a socket for each service, joined to it (solid once the service works). */
export function ServiceMap({ endpoints, busy, onAdd, onManage, onTest, onAuthorize }: {
  endpoints: Endpoint[]; busy: boolean; onAdd: () => void; onManage: (entry: Endpoint) => void;
  onTest: (entry: Endpoint) => void; onAuthorize: (entry: Endpoint) => void;
}) {
  const shown = endpoints.slice(0, sockets.length);
  const used = sockets.slice(0, Math.min(sockets.length, Math.max(4, shown.length + 1)));
  const empty = emptyTilesBut(used.flatMap((at): [number, number][] => [at, beside(at) ? [at[0] + 78, at[1]] : [at[0], at[1] + 78]]));
  return (
    <div className="chn-map-frame">
      <div className="chn-map" data-wide={used.length > 4 || undefined}>
        <span className="chn-glow" aria-hidden="true" />
        {empty.map(([left, top, opacity]) => (
          <span key={`${left}-${top}`} className="chn-empty" aria-hidden="true" style={{ left, top, opacity }} />
        ))}
        <svg className="chn-links" width="815" height="430" viewBox="0 0 815 430" fill="none" aria-hidden="true">
          {used.map(([left, top], index) => <line key={`${left}-${top}`} x1={mapMiddle[0]} y1={mapMiddle[1]} x2={left + 32} y2={top + 32}
            data-on={shown[index] ? state(shown[index]).tone === "good" : false} />)}
        </svg>
        <span className="chn-oma" aria-hidden="true"><img src={objects.omaLogo.src ?? ""} alt="" width={80} height={80} /></span>
        {used.map((at, index) => shown[index]
          ? <ServiceTile key={shown[index].id} entry={shown[index]} at={at} busy={busy} onManage={() => onManage(shown[index])}
            onTest={() => onTest(shown[index])} onAuthorize={() => onAuthorize(shown[index])} />
          : <EmptySocket key={`${at[0]}-${at[1]}`} at={at} onAdd={onAdd} />)}
      </div>
    </div>
  );
}
/* eslint-enable @next/next/no-img-element */

/** The dialog both forms open in, centred over the page column like the Channels dialogs. */
function McpDialog({ title, lead, icon, centre, busy, onClose, children }: {
  title: string; lead: ReactNode; icon: "plug" | "chart"; centre?: number; busy: boolean; onClose: () => void; children: ReactNode;
}) {
  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="chn-scrim" />
        <Dialog.Content className="chn-dialog mcp-dialog" style={centre === undefined ? undefined : { "--chn-centre": `${centre}px` } as CSSProperties}>
          <div className="chn-dialog-head">
            {/* eslint-disable-next-line @next/next/no-img-element -- a small glyph from the design system */}
            <span className="mcp-dialog-icon" data-icon={icon}><img src={`/design-system/mcp/${icon}.svg`} alt="" /></span>
            <div>
              <Dialog.Title asChild><h2>{title}</h2></Dialog.Title>
              <Dialog.Description asChild><p>{lead}</p></Dialog.Description>
            </div>
            <Dialog.Close className="mcp-close" aria-label="Close" disabled={busy}>
              <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M5 5L15 15M15 5L5 15" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
            </Dialog.Close>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function AddService({ centre, busy, error, setup, onClose, onAdd }: {
  centre?: number; busy: boolean; error: string; onClose: () => void;
  /** The campaign tool to connect: its name, address and sign-in come filled in. */
  setup?: ExternalMcpSetup;
  onAdd: (body: object, oauth: boolean, form: HTMLFormElement) => Promise<void>;
}) {
  const [authMode, setAuthMode] = useState<"headers" | "oauth">(setup?.auth ?? "headers");
  const [headerCount, setHeaderCount] = useState(setup?.auth === "headers" ? 1 : 0);
  const [problem, setProblem] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const name = String(fields.get("name") ?? "").trim();
    setProblem("");
    if (!name) return setProblem("Enter a name for this External MCP.");
    const values = authMode === "oauth" ? [] : Array.from({ length: headerCount }, (_, index) => [
      String(fields.get(`header-name-${index}`)).trim().toLowerCase(), String(fields.get(`header-value-${index}`)),
    ]);
    if (new Set(values.map(([name]) => name)).size !== values.length) return setProblem("Use each header name only once.");
    await onAdd({ action: "register", name, url: String(fields.get("url")).trim(),
      ...(authMode === "oauth" ? { auth: "oauth" } : { headers: Object.fromEntries(values) }) }, authMode === "oauth", form);
  }

  return (
    <McpDialog title={setup ? `Connect ${setup.tool.name}` : "Add a service"} icon="plug" centre={centre} busy={busy} onClose={onClose}
      lead={!setup ? "OMA checks the connection and lists its tools. It won’t run any."
        : setup.auth === "oauth" ? `OMA filled this in. You only sign in to ${setup.tool.name}.` : `OMA filled this in. You only add your ${setup.tool.name} key.`}>
      <form onSubmit={submit} className="chn-form" autoComplete="off">
        <fieldset className="chn-fields" disabled={busy}>
          <div className="chn-field">
            <label className="chn-label" htmlFor="external-mcp-name">Name</label>
            <input id="external-mcp-name" className="chn-input" name="name" required maxLength={120} defaultValue={setup?.tool.name} placeholder="e.g. Marketing analytics" aria-describedby="external-mcp-name-help" />
            <small id="external-mcp-name-help">You’ll see this name in each campaign’s Tools.</small>
          </div>
          <div className="chn-field">
            <label className="chn-label" htmlFor="external-mcp-url">MCP URL</label>
            <input id="external-mcp-url" className="chn-input" name="url" type="url" required maxLength={2048} defaultValue={setup?.url} readOnly={Boolean(setup)}
              placeholder="https://example.com/mcp" aria-describedby="external-mcp-url-help" />
            <small id="external-mcp-url-help">{setup ? `The official ${setup.tool.name} address.` : "Public HTTPS only. Leave out keys and passwords. You can’t edit it later."}</small>
          </div>
          <fieldset className="mcp-auth">
            <legend className="chn-label">How it signs in</legend>
            <label><input type="radio" name="auth" value="headers" checked={authMode === "headers"} onChange={() => setAuthMode("headers")} />
              <strong>API key or none</strong><span>Add a header if it needs one</span></label>
            <label><input type="radio" name="auth" value="oauth" checked={authMode === "oauth"} onChange={() => setAuthMode("oauth")} />
              <strong>Sign in with OAuth</strong><span>You approve it on their site</span></label>
          </fieldset>
          {authMode === "oauth" && <p className="chn-text">After adding it, sign in with the service. Its tokens stay in the protected Workspace.</p>}
          {authMode === "headers" && Array.from({ length: headerCount }, (_, index) => <div className="mcp-header" key={index}>
            <div className="chn-field">
              <label className="chn-label" htmlFor={`external-mcp-header-name-${index}`}>Header {index + 1} name</label>
              <input id={`external-mcp-header-name-${index}`} className="chn-input" name={`header-name-${index}`} required maxLength={64}
                defaultValue={index === 0 ? setup?.header : undefined} placeholder="Authorization" />
            </div>
            <div className="chn-field">
              <label className="chn-label" htmlFor={`external-mcp-header-value-${index}`}>Header {index + 1} value</label>
              <input id={`external-mcp-header-value-${index}`} className="chn-input" name={`header-value-${index}`} type="password" autoComplete="new-password" required maxLength={1024} />
            </div>
          </div>)}
          <p className="mcp-callout">
            <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M10 2.5L4.2 4.7V9.4C4.2 13 6.6 16.1 10 17.5C13.4 16.1 15.8 13 15.8 9.4V4.7L10 2.5Z" stroke="#9A6A12" strokeWidth="1.4" strokeLinejoin="round" /></svg>
            Agents get the same access as the account you connect, and changes they make there skip Approvals.
          </p>
        </fieldset>
        {(problem || error) && <p className="chn-problem" role="alert">{problem || error}</p>}
        <div className="mcp-dialog-foot">
          {authMode === "headers" && headerCount < 8 && <button type="button" className="chn-xs" disabled={busy} onClick={() => setHeaderCount(headerCount + 1)}>
            <span aria-hidden="true">+</span> Add header</button>}
          {authMode === "headers" && headerCount > 0 && <button type="button" className="mcp-quiet" disabled={busy} onClick={() => setHeaderCount(headerCount - 1)}>Remove last header</button>}
          <span className="chn-foot-space" />
          <button type="button" className="chn-tertiary" disabled={busy} onClick={onClose}>Cancel</button>
          <button type="submit" className="chn-primary" disabled={busy}>{busy ? "Adding…" : setup && authMode === "oauth" ? "Add and sign in" : "Add service"}</button>
        </div>
      </form>
    </McpDialog>
  );
}

function ManageService({ entry, centre, busy, error, onClose, onTest, onAuthorize, onRevoke }: {
  entry: Endpoint; centre?: number; busy: boolean; error: string; onClose: () => void;
  onTest: () => void; onAuthorize: () => void; onRevoke: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  return (
    <McpDialog title={entry.name} icon="chart" centre={centre} busy={busy} onClose={onClose} lead={<span className="mcp-url">{entry.url}</span>}>
      <div className="chn-body" data-gap="fields">
        <dl className="mcp-facts">
          <div><dt>Status</dt><dd><Pill entry={entry} /></dd></div>
          <div><dt>How it signs in</dt><dd>{authentication(entry)}</dd></div>
        </dl>
        <p className="chn-text">{stateLine(entry)} Testing starts the connection and lists its tools; it never calls one.</p>
        {confirm && <p className="chn-problem" role="alert">Revoke this service? Connected campaigns will lose access. Registering a replacement will not reconnect them.</p>}
        {error && <p className="chn-problem" role="alert">{error}</p>}
      </div>
      <div className="mcp-dialog-foot">
        {confirm ? <>
          <span className="chn-foot-space" />
          <button type="button" className="chn-tertiary" disabled={busy} onClick={() => setConfirm(false)}>Cancel</button>
          <button type="button" className="chn-primary" data-tone="danger" disabled={busy} onClick={onRevoke}>{busy ? "Revoking…" : "Revoke"}</button>
        </> : <>
          <button type="button" className="chn-tertiary" data-tone="danger" disabled={busy} onClick={() => setConfirm(true)}>Revoke</button>
          <span className="chn-foot-space" />
          {entry.auth === "oauth" && <button type="button" className={entry.authorized ? "chn-secondary" : "chn-primary"} disabled={busy} onClick={onAuthorize}>
            {entry.authorized ? "Sign in again" : "Sign in"}</button>}
          <button type="button" className={entry.auth === "oauth" && !entry.authorized ? "chn-secondary" : "chn-primary"} disabled={busy} onClick={onTest}>
            {busy ? "Testing…" : "Test it"}</button>
        </>}
      </div>
    </McpDialog>
  );
}

/** Connecting one campaign tool, from adding its server to using it in the campaign, with the way back always in view. */
export function SetupPanel({ setup, data, busy, onAdd, onAuthorize, onUse }: {
  setup: ExternalMcpSetup; data?: ExternalMcps; busy: boolean;
  onAdd: () => void; onAuthorize: (entry: Endpoint) => void; onUse: (entry: Endpoint) => void;
}) {
  const { campaign, tool, back } = setup;
  const entry = data && endpointAt(data.endpoints, setup.url);
  const ready = entry && signedInToMcp(entry);
  const linked = ready && setup.linked === entry.id;
  const line = !data ? "Checking…"
    : !data.available ? `${tool.name} can’t be added on this installation.`
      : linked ? `${campaign.name} uses ${tool.name}.`
        : ready ? `${tool.name} is ready. Use it in ${campaign.name}.`
          : entry ? `${tool.name} is added. Sign in to finish.`
            : setup.auth === "oauth" ? `Add ${tool.name}, then sign in to your account.` : `Add ${tool.name} with the key from your account.`;
  return (
    <section className="mcp-setup" aria-labelledby="mcp-setup-title">
      <div>
        <h2 id="mcp-setup-title">Connect {tool.name}</h2>
        <p role="status">{line}</p>
      </div>
      <Link className="chn-secondary" href={back}>Back to {campaign.name}</Link>
      {data?.available && !linked && (ready
        ? <button type="button" className="chn-primary" disabled={busy} onClick={() => onUse(entry)}>Use {tool.name}</button>
        : entry ? <button type="button" className="chn-primary" disabled={busy} onClick={() => onAuthorize(entry)}>Sign in to {tool.name}</button>
          : <button type="button" className="chn-primary" disabled={busy} onClick={onAdd}>Add {tool.name}</button>)}
    </section>
  );
}

export function ExternalMcpManager({ setup, setupProblem, connect }: {
  /** The campaign tool to connect, when a campaign sent the owner here; or why it can't be. */
  setup?: ExternalMcpSetup;
  setupProblem?: ExternalMcpSetupResult["problem"];
  /** Saves which source a campaign's tool uses. */
  connect: typeof saveCampaignIntegrationConnectionAction;
}) {
  const router = useRouter();
  const [data, setData] = useState<ExternalMcps>();
  const [error, setError] = useState("");
  const [working, setWorking] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [notice, setNotice] = useState("");
  const [dialog, setDialog] = useState<{ kind: "add"; setup?: ExternalMcpSetup } | { kind: "manage"; id: string }>();
  const [centre, setCentre] = useState<number>();
  const page = useRef<HTMLDivElement>(null);
  const busy = Boolean(working);
  const toolName = setup?.tool.name;
  const look = () => { setError(""); setNotice(""); setAttempt((value) => value + 1); };
  // The form opens by itself once, for a tool whose server isn't added yet.
  const offered = useRef(false);

  const open = useCallback((next: NonNullable<typeof dialog>) => {
    const box = page.current?.closest(".stg-page")?.getBoundingClientRect();
    setCentre(box ? box.left + box.width / 2 : undefined);
    setError("");
    setDialog(next);
  }, []);
  const offer = useEffectEvent((found: ExternalMcps) => {
    if (!setup || offered.current) return;
    offered.current = true;
    if (found.available && !endpointAt(found.endpoints, setup.url)) open({ kind: "add", setup });
  });

  useEffect(() => {
    const controller = new AbortController();
    void registry(controller.signal).then((found) => {
      setData(found);
      offer(found);
    }, (cause) => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Couldn’t load External MCPs.");
    });
    return () => controller.abort();
  }, [attempt]);

  /** Poll until the Workspace has exchanged the code and listed the endpoint's tools. */
  const finish = useCallback(async (id: string, flow: ExternalMcpFlow) => {
    setWorking("Finishing authorization…");
    setError("");
    try {
      let current = flow;
      for (let tries = 0; current.status === "starting" && tries < 60; tries++) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        const result = await registry(undefined, { action: "oauth-status", id, flow_id: current.flow_id });
        setData(result);
        current = result.flow ?? current;
      }
      if (current.status === "approved") setNotice(toolName ? `You’re signed in to ${toolName}.` : "Endpoint authorized and given to the default agent. Choose it by name in Campaign Tools for a campaign.");
      else setError(current.status === "error" ? "Authorization failed. The endpoint must support MCP OAuth with dynamic client registration."
        : "Authorization is taking longer than expected. Refresh to check its status.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn’t confirm the authorization.");
    } finally {
      setWorking("");
    }
  }, [toolName]);

  useEffect(() => {
    // Deferred so React's development double-run of effects reads the return state once.
    const timer = setTimeout(() => {
      const query = new URLSearchParams(window.location.search);
      const result = query.get("oauth");
      if (!result) return;
      const pending = sessionStorage.getItem(pendingFlowKey);
      let saved: { id?: string; flow_id?: string; campaign?: string; tool?: string } = {};
      try { saved = JSON.parse(pending ?? "{}") ?? {}; } catch { /* treated as no pending flow */ }
      if (saved.campaign && saved.tool && !query.has("campaign")) {
        // The provider sends the owner back without the campaign tool they came for: open the page for it again.
        window.location.replace(`${externalMcpSetupPath(saved.campaign, saved.tool)}&${new URLSearchParams({ oauth: result })}`);
        return;
      }
      sessionStorage.removeItem(pendingFlowKey);
      query.delete("oauth");
      window.history.replaceState(null, "", window.location.pathname + (query.size ? `?${query}` : ""));
      if (result === "returned" && saved.id && saved.flow_id) {
        void finish(saved.id, { flow_id: saved.flow_id, status: "starting", authorization_url: null });
      } else if (returnCopy[result]) {
        setError(returnCopy[result]);
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [finish]);

  async function authorize(entry: Endpoint) {
    setWorking("Starting authorization…");
    setError("");
    setNotice("");
    try {
      const result = await registry(undefined, { action: "authorize", id: entry.id });
      setData(result);
      const flow = result.flow;
      if (flow?.status === "authorization_required" && flow.authorization_url) {
        sessionStorage.setItem(pendingFlowKey, JSON.stringify({ id: entry.id, flow_id: flow.flow_id,
          ...(setup && { campaign: setup.campaign.id, tool: setup.tool.id }) }));
        window.location.assign(flow.authorization_url);
        return;
      }
      setWorking("");
      setDialog(undefined);
      if (flow) await finish(entry.id, flow);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn’t start the authorization.");
      setWorking("");
    }
  }

  async function act(body: object, pending: string) {
    setWorking(pending);
    setError("");
    setNotice("");
    try {
      const result = await registry(undefined, body);
      setData(result);
      return result;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn’t update External MCPs.");
    } finally {
      setWorking("");
    }
  }

  /** Saves the server as the campaign tool's source, then goes back to the campaign. */
  async function use(entry: Endpoint) {
    if (!setup) return;
    if (!setup.revision) return setError("OMA couldn’t read the campaign. Reload this page and try again.");
    setWorking(`Connecting ${setup.tool.name}…`);
    setError("");
    setNotice("");
    try {
      const result = await connect(setup.campaign.id, setup.tool.id, { source: "external-mcp", endpoint_id: entry.id }, setup.revision);
      if (result.staged) return router.push(setup.back);
      setError(result.error ?? "Couldn’t save the connection. Try again.");
      // The campaign may have changed meanwhile: read it again for the next try.
      router.refresh();
    } catch {
      setError("Couldn’t save the connection. Try again.");
    } finally {
      setWorking("");
    }
  }

  async function add(body: object, oauth: boolean, form: HTMLFormElement) {
    const forTool = dialog?.kind === "add" ? dialog.setup : undefined;
    const result = await act(body, "Adding External MCP…");
    if (!result) return;
    form.reset();
    setDialog(undefined);
    const added = forTool && endpointAt(result.endpoints, forTool.url);
    if (added) {
      // The owner came to connect this one, so its sign-in opens right away.
      if (!signedInToMcp(added)) return authorize(added);
      return setNotice(`${forTool.tool.name} is added.`);
    }
    setNotice(oauth ? "External MCP added. Authorize it to give it to the default agent."
      : "External MCP added and given to the default agent. Choose it by name in Campaign Tools to use it in a campaign.");
  }

  const test = (entry: Endpoint) => void act({ action: "test", id: entry.id }, "Testing discovery…");
  const managed = dialog?.kind === "manage" ? data?.endpoints.find((entry) => entry.id === dialog.id) : undefined;
  const connected = data?.endpoints.filter((entry) => state(entry).tone === "good").length ?? 0;
  const overflow = data?.endpoints.slice(sockets.length) ?? [];
  const addButton = !data && !error ? <Bone w={150} h={36} r={8} /> : data?.available && <button type="button" className="chn-connect-button" disabled={busy} onClick={() => open({ kind: "add" })}>
    <span aria-hidden="true">+</span> Add a service</button>;

  return <SettingsPage current="external-mcp" className="external-mcps" action={addButton || undefined}>
    {setupProblem && <section className="mcp-setup" aria-label="Connect a campaign tool">
      <p role="alert">{setupProblem.text}</p>
      <Link className="chn-secondary" href={setupProblem.back ?? "/campaigns"}>{setupProblem.back ? "Back to the campaign" : "Open campaigns"}</Link>
    </section>}
    {setup && <SetupPanel setup={setup} data={data} busy={busy} onAdd={() => open({ kind: "add", setup })}
      onAuthorize={(entry) => void authorize(entry)} onUse={(entry) => void use(entry)} />}
    <section className="mcp-services" aria-label="Your services" ref={page}>
      <div className="chn-card-top">
        <p>Plug in outside services, and your agents can use their tools.</p>
        {error !== stillStarting && <button type="button" className="chn-secondary" disabled={busy} onClick={look}>
          <span aria-hidden="true">↻</span> Refresh status</button>}
      </div>
      {!dialog && error && (error === stillStarting ? <StillStarting retry={look} /> : <p className="chn-problem" role="alert">{error}</p>)}
      {(working || notice) && !dialog && <p className="chn-note" role="status">{working || notice}</p>}
      {!data && !error && <Busy label="Loading External MCP…" className="sk-settings"><MapBones /></Busy>}
      {data && !data.available && <p className="chn-note" role="status">Registration is unavailable on this deployment. It requires a protected native OMA installation. Operator-approved endpoints, if configured, can still be used in Campaign Tools.</p>}
      {data?.available && <>
        <ServiceMap endpoints={data.endpoints} busy={busy} onAdd={() => open({ kind: "add" })} onManage={(entry) => open({ kind: "manage", id: entry.id })}
          onTest={test} onAuthorize={(entry) => void authorize(entry)} />
        {overflow.length > 0 && <ul className="mcp-more" aria-label="More services">
          {overflow.map((entry) => <li key={entry.id}><button type="button" onClick={() => open({ kind: "manage", id: entry.id })}>
            {entry.name} <Pill entry={entry} /></button></li>)}
        </ul>}
        <div className="chn-legend">
          <strong>{data.endpoints.length ? `${connected} connected` : "Nothing connected yet"}</strong>
          <span><i data-on="true" aria-hidden="true" />Connected</span>
          <span><i aria-hidden="true" />Empty</span>
        </div>
      </>}
    </section>
    {dialog?.kind === "add" && <AddService setup={dialog.setup} centre={centre} busy={busy} error={error} onClose={() => setDialog(undefined)} onAdd={add} />}
    {managed && <ManageService entry={managed} centre={centre} busy={busy} error={error} onClose={() => setDialog(undefined)}
      onTest={() => test(managed)} onAuthorize={() => void authorize(managed)}
      onRevoke={async () => {
        if (await act({ action: "revoke", id: managed.id }, "Revoking endpoint…")) {
          setDialog(undefined);
          setNotice("Endpoint revoked.");
        }
      }} />}
  </SettingsPage>;
}
