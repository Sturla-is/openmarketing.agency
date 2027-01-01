/**
 * The last step: the campaign's tools, each a tile to connect or take off, with the test account and the badge choice
 * when the campaign asks for them. Once nothing is missing, the button in the row under them starts the campaign.
 */

"use client";

import { BadgeCheck, Check, KeyRound, Plus, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useEffectEvent, useState, type ReactNode } from "react";

import {
  composioSignInAction, saveBadgeChoiceAction, saveCampaignIntegrationConnectionAction, updateAppLoginAction, updateCampaignToolAction,
} from "@/app/actions/workspace";
import { AppLoginAsk } from "@/components/campaigns/app-login";
import { badgeChoices, BadgeOptions, badgeQuestion } from "@/components/campaigns/badge-choice";
import { CampaignToolPicker } from "@/components/campaigns/campaign-tool-picker";
import { ComposioWalletNote } from "@/components/campaigns/composio-wallet-note";
import { confirmAction, Cushion, HarborDialog } from "@/components/design-system";
import { PlanDialog, type PlanDrawing } from "@/components/campaigns/plan/plan-graph";
import { SectionSkeleton } from "@/components/shared/skeleton-parts";
import { ToolAccountPicker, ToolFace, useToolAccount } from "@/components/campaigns/tool-account";
import {
  anotherAccount, appHost, appStarting, choosesAccount, connectsByMcp, isAlternative, localAppPreview, missingNeeds, needsAppLogin, reuseChoices, signInFallback, spendsOwnWallet, toolConnected, toolStep, toolVia, type ToolStep,
} from "@/lib/campaigns/campaign-tools-view";
import { groupLine, toolGroups, ungroupedTools, type ToolGroup } from "@/lib/campaigns/tool-groups";
import type { GuidedCampaign } from "@/lib/onboarding/first-campaign";
import { appsToInstall } from "@/lib/onboarding/setup-questions";
import { openComposioSignIn } from "@/lib/campaigns/open-composio-sign-in";
import { stepTools } from "@/lib/campaigns/plan-flow";
import type { BadgeHandling, CampaignAppLogin, CampaignMode, CampaignToolConnections, IntegrationBinding, ToolIntegration } from "@/lib/server/agent/agent-workspace";
import { useCampaignTools } from "@/lib/campaigns/use-campaign-tools";
import { usePlainWords } from "@/components/shell/desktop-mode";
import "@/components/campaigns/app-login.css";
import "@/components/campaigns/badge-choice.css";
import "@/components/campaigns/campaign-tool-picker.css";
import "@/components/campaigns/composio-wallet-note.css";
import "@/components/campaigns/tool-account.css";

import { Stepper } from "./steps";
import { Thinking } from "./thinking";

type Badges = { mode: CampaignMode; chosen: BadgeHandling | null };
const names = new Intl.ListFormat("en-GB", { type: "conjunction" });
const unchecked = "Couldn’t check the tools. Check that oma-agent is running, then try again.";

export function ConnectStep({ campaign, drawing, initial, appLogin, badges, revision, retrying, onSetUpAgain, onReady }: {
  campaign: GuidedCampaign;
  drawing?: PlanDrawing;
  initial?: CampaignToolConnections;
  appLogin?: CampaignAppLogin;
  badges?: Badges;
  revision?: string;
  retrying: boolean;
  /** Tries a setup that stopped again. */
  onSetUpAgain: () => void;
  /** Whether nothing is missing any more, so the campaign can start. */
  onReady: (ready: boolean) => void;
}) {
  const { setup, running } = campaign;
  return (
    <>
      <Stepper step="connect" />
      {running ? <p>Everything is connected.</p>
        : setup === "planning" || setup === "installing" ? <EarlyTools campaign={campaign} setup={setup} initial={initial} />
        : setup === "blocked" ? <>
          <p>I can’t finish this campaign’s plan yet: a step of it stopped and needs you.</p>
          <p className="fc-ask"><Cushion asChild size="control"><Link href="/approvals">See what it needs</Link></Cushion></p>
        </> : setup === "failed" ? <>
          <p>The plan is ready, but I couldn’t set the campaign up.</p>
          <p className="fc-ask"><Cushion type="button" size="control" disabled={retrying} onClick={onSetUpAgain}>{retrying ? "Trying again…" : "Try again"}</Cushion></p>
        </> : <Tools campaign={campaign} drawing={drawing} initial={initial} appLogin={appLogin} badges={badges} savedRevision={revision} onReady={onReady} />}
    </>
  );
}

/** Without Composio nothing can be signed in to: the owner adds its key, unless the hosting service supplies the keys. */
function ComposioKeyNote({ hostKeys, desktop }: { hostKeys?: boolean; desktop?: boolean }) {
  if (hostKeys) return <p className="fc-notice">{desktop ? "App sign-ins aren’t ready yet. Try again in a moment." : "Your hosting service hasn’t turned on app sign-ins yet."}</p>;
  return <p className="fc-notice">OMA signs in to your apps through Composio. <a href="/settings/agents#composio-url" target="_blank" rel="noreferrer">Add your Composio key</a> first, then come back here.</p>;
}

/**
 * While the campaign's own plan, which names all its tools, is being written: the apps its play always uses, to connect
 * meanwhile. The owner only signs in; the campaign takes the accounts over once it is installed.
 */
function EarlyTools({ campaign, setup, initial }: { campaign: GuidedCampaign; setup: "planning" | "installing"; initial?: CampaignToolConnections }) {
  const say = usePlainWords();
  const { status: { data, loading }, refresh, expectSignIn } = useCampaignTools(campaign.id, initial, say(unchecked, 200));
  const rows = data?.early ? data.integrations ?? [] : [];
  const alone = data ? ungroupedTools(data) : [];
  const groups = data ? toolGroups(data) : [];
  // What is left for the owner: OMA installs and connects the apps they said yes to itself.
  const own = alone.filter((row) => !installsItself(campaign, row));
  const apps = names.format(own.map(({ name }) => name));
  const connected = data && own.every((row) => signedIn(row, data));
  const tiles = (tools: ToolIntegration[], status: CampaignToolConnections) => tools.map((row) => (
    <ToolTile key={row.id} campaign={campaign} row={row} status={status} revision={status.revision} checking={loading}
      refresh={refresh} expectSignIn={expectSignIn} />
  ));
  return (
    <>
      <p>
        Last step. {!data || !rows.length ? setup === "planning" ? "I need the full plan first, because it says which tools the campaign uses."
          : "The tools the campaign uses show up here once it is set up."
          : !own.length ? (rows.every((row) => installsItself(campaign, row)) ? "I connect its apps once the plan is ready." : "You can choose some of its tools now.")
          : connected ? `${apps} ${own.length === 1 ? "is" : "are"} connected.`
            : `This campaign always uses ${apps}, so you can connect ${own.length === 1 ? "it" : "them"} now.`}
      </p>
      {data && rows.length > 0 && (
        <>
          {!data.configured && <ComposioKeyNote hostKeys={data.hostKeys} desktop={data.desktop} />}
          {alone.length > 0 && <div className="fc-tools">{tiles(alone, data)}</div>}
          {groups.map((group) => <Alternatives key={group.id} group={group} connected={group.rows.some((row) => signedIn(row, data))}>{tiles(group.rows, data)}</Alternatives>)}
        </>
      )}
      <Thinking campaignId={campaign.id} setup={setup} />
      <p className="fc-quiet">
        {setup === "planning" ? "I’m writing the full plan for your brand now, which usually takes a few minutes. "
          : "The full plan is written. I’m setting up the campaign’s team now, which takes a few more minutes. "}
        {rows.length > 0 && "If it needs more tools, they show up here. "}You can close this page: I’ll keep your place.
      </p>
    </>
  );
}

function Tools({ campaign, drawing, initial, appLogin, badges, savedRevision, onReady }: {
  campaign: GuidedCampaign; drawing?: PlanDrawing; initial?: CampaignToolConnections; appLogin?: CampaignAppLogin; badges?: Badges;
  savedRevision?: string; onReady: (ready: boolean) => void;
}) {
  const router = useRouter();
  const say = usePlainWords();
  const { status, refresh, expectSignIn } = useCampaignTools(campaign.id, initial, say(unchecked, 200));
  const [adding, setAdding] = useState(false);
  const [reading, setReading] = useState(false);
  const { data, loading } = status;
  const rows = data?.integrations ?? [];
  const revision = data?.revision ?? savedRevision;
  const needs = data ? missingNeeds(data) : [];
  // Started now, the team would begin without an app the owner asked for, so the start waits while it is installed.
  const installing = data ? rows.filter((row) => !toolConnected(row, data) && appStarting(row) && installsItself(campaign, row)).map(({ name }) => name) : [];
  const tools = needs.filter(({ name, chooseFrom }) => !chooseFrom && !installing.includes(name)).map(({ name }) => name);
  const skipped = data && toolGroups(data).some((group) => group.rows.some((row) => !toolConnected(row, data)));
  const tiles = (rows: ToolIntegration[], status: CampaignToolConnections) => rows.map((row) => (
    <ToolTile key={row.id} campaign={campaign} row={row} status={status} revision={revision} checking={loading}
      refresh={refresh} expectSignIn={expectSignIn} />
  ));
  const missing = [
    ...(installing.length ? [`${names.format(installing)} ${installing.length === 1 ? "is" : "are"} installed`] : []),
    ...(tools.length ? [`${tools.length > 4 ? "they" : names.format(tools)} ${tools.length === 1 ? "is" : "are"} connected`] : []),
    ...needs.flatMap(({ name, chooseFrom }) => chooseFrom ? [`you connect one tool for ${name}`] : []),
    ...(needsAppLogin(appLogin) ? ["you add the test account"] : []), ...(badges && !badges.chosen ? ["you choose what to do with badges"] : []),
  ];
  const ready = Boolean(data) && !missing.length;
  const tell = useEffectEvent(onReady);
  useEffect(() => { tell(ready); }, [ready]);
  const steps = drawing?.flow.steps.length ?? 0;
  return (
    <>
      {ready ? <p>{skipped ? "Everything the campaign needs is connected." : "Everything is connected."} Start the campaign when you’re ready.</p> : (
        <p>
          Last step. These are the tools I suggest. Click Connect to add one, or × to remove any you don’t need. You can also add your own
          tools and they show up here.{missing.length > 0 && ` Once ${names.format(missing)}, you can start the campaign.`}
        </p>
      )}
      {campaign.plan?.own && drawing && (
        <PlanDialog name={campaign.name} plan={drawing} open={reading} onOpenChange={setReading}
          trigger={<button type="button" className="fc-plan-ready"><Check size={14} strokeWidth={2.6} aria-hidden="true" />The full plan is ready <span>· {steps} {steps === 1 ? "step" : "steps"}, written for your brand</span></button>} />
      )}
      {data?.configured === false && rows.some(({ composio }) => composio) && <ComposioKeyNote hostKeys={data.hostKeys} desktop={data.desktop} />}
      {!data && status.loading && <SectionSkeleton label="Checking the campaign’s tools…" shape="cards" count={3} />}
      {status.error && <p className="fc-problem" role="alert">{status.error} <button type="button" className="ds-quiet-link" onClick={() => void refresh(true)}>Try again</button></p>}
      {data && (
        <div className="fc-tools">
          {tiles(ungroupedTools(data), data)}
          {appLogin && <LoginTile campaignId={campaign.id} login={appLogin} />}
          {badges && <BadgeTile campaignId={campaign.id} badges={badges} revision={revision}
            onSaved={() => { void refresh(true); router.refresh(); }} />}
          <button type="button" className="fc-tool" data-add="" onClick={() => setAdding(true)}>
            <span className="fc-tool-logo"><Plus size={22} strokeWidth={1.8} aria-hidden="true" /></span>
            <strong>Add tools</strong>
            <span className="fc-tool-note">Connect any app</span>
          </button>
        </div>
      )}
      {data && toolGroups(data).map((group) => <Alternatives key={group.id} group={group} installing={group.rows.some(({ name }) => installing.includes(name))} connected={group.rows.some((row) => toolConnected(row, data))}>{tiles(group.rows, data)}</Alternatives>)}
      {adding && (
        <HarborDialog title="Add tools" description="Search for an app, add it to the campaign, then connect it here." width="wide" onClose={() => setAdding(false)}>
          <CampaignToolPicker campaignId={campaign.id} revision={revision} added={new Set(rows.map(({ id }) => id))} disabled={status.loading} hostKeys={data?.hostKeys}
            onAdded={() => void refresh()} onClose={() => setAdding(false)} />
        </HarborDialog>
      )}
    </>
  );
}

/** Several tools for one job, such as video generation, of which one is enough. */
function Alternatives({ group, connected, installing = false, children }: { group: ToolGroup; connected: boolean; installing?: boolean; children: ReactNode }) {
  const { id, name } = group;
  return (
    <section className="fc-group" aria-labelledby={`fc-group-${id}`}>
      <h3 id={`fc-group-${id}`}>{name}</h3>
      <p>{installing && !connected ? "I’m installing it for this campaign. You can close this page meanwhile." : groupLine(group, connected)}</p>
      <div className="fc-tools">{children}</div>
    </section>
  );
}

/** A tile in the design's shape: take off at the top left, connect or connected at the top right, then what it is and why. */
function Tile({ logo, name, title = name, note, done, working, action, remove, problem, account }: {
  logo: ReactNode; name: string; note?: string; done: boolean;
  /** OMA is still installing or starting it, which its note says: a turning ring in place of the button. */
  working?: boolean;
  /** The name of the account a connected tool works on, which it shows in place of its own. */
  title?: string;
  /** The tool's accounts to switch between. */
  account?: ReactNode;
  action?: { label: string; busy?: boolean; press: () => void }; remove?: { busy: boolean; press: () => void }; problem?: string;
}) {
  return (
    <article className="fc-tool" aria-label={name} data-on={done || undefined}>
      {remove && <button type="button" className="fc-tool-remove" aria-label={`Remove ${name} from the campaign`} title="Remove" disabled={remove.busy} onClick={remove.press}>
        <X size={12} strokeWidth={2.2} aria-hidden="true" /></button>}
      {done ? <span className="fc-tool-on"><i aria-hidden="true" /><span className="sr-only">Connected</span></span>
        : working ? <span className="fc-tool-working" aria-hidden="true"><span className="ds-ring" /></span>
        : action && <button type="button" className="fc-tool-go" aria-label={`${action.label}: ${name}`} disabled={action.busy} onClick={action.press}>{action.label}</button>}
      <span className="fc-tool-logo">{logo}</span>
      <strong title={title}>{title}</strong>
      {problem ? <span className="fc-tool-note" data-problem="" role="alert">{problem}</span> : note && <span className="fc-tool-note" title={note}>{note}</span>}
      {account}
    </article>
  );
}

/** Whether the owner said yes to OMA installing this app, so OMA connects it too. */
const installsItself = ({ questions = [], answers = {} }: GuidedCampaign, { id }: ToolIntegration) => appsToInstall(questions, answers).includes(id);

/** Whether the owner's account of a tool is there for the campaign to use, before the campaign can have a link to it. */
const signedIn = (row: ToolIntegration, { connections }: CampaignToolConnections) => connections[row.composio ?? ""] === true;

/** Whether connecting a tool starts with a sign-in, which can be done before the campaign can keep a choice. */
const signedInFirst = (row: ToolIntegration, status: CampaignToolConnections, campaign: string) =>
  Boolean(row.composio && toolStep(row, status, campaign, "connect").composio);

/** One way to connect a tool, to choose from when there is more than one, or when it costs something or leads elsewhere. */
type Way = { label: string; note: string; href?: string; press?: () => void };

function ToolTile({ campaign, row, status, revision, checking, refresh, expectSignIn }: {
  campaign: GuidedCampaign; row: ToolIntegration; status: CampaignToolConnections; revision?: string; checking: boolean;
  refresh: (fresh?: boolean) => Promise<void>; expectSignIn: () => void;
}) {
  const [busy, setBusy] = useState<"connect" | "remove">();
  const [choosing, setChoosing] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [problem, setProblem] = useState<string>();
  const { name } = row;
  // Until its own plan is written, nothing can be saved on the campaign: signing in is all there is to do.
  const { early } = status;
  const done = early ? signedIn(row, status) : toolConnected(row, status);
  const step = campaign.plan?.flow.steps.find((item) => stepTools(item).includes(row.id));

  async function change(what: "connect" | "remove", save: (revision: string) => Promise<{ staged?: boolean; error?: string }>, failure: string) {
    if (!revision || busy) return false;
    setBusy(what);
    setProblem(undefined);
    try {
      const result = await save(revision);
      if (result.staged) await refresh();
      else setProblem(result.error ?? failure);
      return result.staged === true;
    } catch {
      setProblem(failure);
      return false;
    } finally {
      setBusy(undefined);
    }
  }
  const connect = (binding: IntegrationBinding) => change("connect", (at) => saveCampaignIntegrationConnectionAction(campaign.id, row.id, binding, at), "Couldn’t connect it. Try again.");
  const { chosen, account, choose } = useToolAccount(row, connect);
  async function remove() {
    if (!(await confirmAction({ title: `Remove ${name} from this campaign?`, yes: "Remove", danger: true,
      about: "The agents won’t use it, and you can add it again with Add tools." }))) return;
    void change("remove", (at) => updateCampaignToolAction(campaign.id, row.id, "remove", at), "Couldn’t remove it. Try again.");
  }
  function act(next: ToolStep) {
    setChoosing(false);
    if (next.check) return void refresh(true);
    // Choosing Composio first means it's used as soon as the account is signed in.
    if (next.binding && !early) void connect(next.binding);
    if (!next.composio) return;
    // Opens its tab inside this click, before any wait, so no pop-up blocker stops it.
    void openComposioSignIn(() => composioSignInAction(campaign.id, row.id), status.hostKeys).then((result) => {
      if (result.signedIn) void refresh(true);
      else if (!result.url) setProblem(signInFallback(result, name, status.hostKeys));
    });
    expectSignIn();
    setSigningIn(true);
  }

  // A connection another campaign or OMA has for this tool comes first, then an account of its own, then the owner's server.
  const choices = done || early ? [] : reuseChoices(status, row.id, row.binding);
  const way = (next: ToolStep, label = next.label ?? `Connect ${name}`): Way => ({ label, note: next.note, ...(next.href ? { href: next.href } : { press: () => act(next) }) });
  // Before the plan is written nothing can be saved, so a tool that needs a choice rather than a sign-in waits for it.
  const mine = early && !done && installsItself(campaign, row);
  const later = early && !done && (mine || connectsByMcp(row) || (isAlternative(row, status) && !signedInFirst(row, status, campaign.id)));
  const signIn = row.composio ? toolStep(row, status, campaign.id, "connect") : undefined;
  const another = signIn && !signIn.unavailable && (choices.length ? anotherAccount(signIn, choices) : signIn);
  const hosted = row.local && localAppPreview(row).state !== "unsupported";
  const own = hosted || !row.composio ? toolStep(row, status, campaign.id, "self") : undefined;
  const ways: Way[] = done || later ? [] : [
    ...choices.map(({ label, note, binding }) => ({ label, note, press: () => { setChoosing(false); void connect(binding); } })),
    ...(another ? [way(another, choices.length ? "Connect another account" : undefined)] : []),
    ...(own && !own.unavailable ? [way(own)] : []),
  ];
  // The host is still busy with it, so there is nothing to press: the page looks again by itself.
  const installs = installsItself(campaign, row);
  const working = !done && ways.length < 2 && appStarting(row);
  // A tool that can't be connected here has nothing to press: its tile says so, and it can be removed.
  const unavailable = mine ? (localAppPreview(row).state === "ready" ? "Installed. I’ll connect it once the plan is ready." : "I’ll connect it once it’s installed and the plan is ready.")
    : later ? `You can choose ${name} once the plan is ready.`
    : !done && !ways.length ? [signIn, own].find((next) => next?.unavailable)?.note : undefined;
  const paid = !done && spendsOwnWallet(row, status);
  const only = ways.length === 1 && !paid ? ways[0].press : undefined;
  // A connected tool says which account it works on; with several, the picker does. A tile has room for four short lines.
  const note = done ? (choosesAccount(row) ? undefined : account?.name ? account.label : toolVia(row, status))
    : working ? !installs ? "Starting… You can connect it in a moment." : `Installing… I’ll connect it ${early ? "once the plan is ready" : "when it’s ready"}.`
    : unavailable ?? (signingIn ? "Sign in on Composio’s page, then come back here."
      : row.account_missing ? `The chosen account is signed out. ${choosesAccount(row) ? "Choose another or sign in" : "Sign in"} again.`
        : step?.text ?? "For the work in this campaign’s plan.");
  return (
    <>
      <Tile logo={<ToolFace row={row} account={done ? account : undefined} letterClass="fc-tool-letter" />} name={name}
        title={done ? account?.title : undefined} note={note} done={done} working={working} problem={problem}
        action={unavailable ? undefined : signingIn ? { label: checking ? "Checking…" : "Check again", busy: checking, press: () => void refresh(true) }
          : { label: busy === "connect" ? "Connecting…" : "Connect", busy: Boolean(busy) || !revision, press: only ?? (() => setChoosing(true)) }}
        remove={early ? undefined : { busy: Boolean(busy) || !revision, press: remove }}
        account={<ToolAccountPicker row={row} chosen={chosen} disabled={Boolean(busy) || checking || !revision} onChoose={choose} />} />
      {choosing && (
        <HarborDialog title={`Connect ${name}`} onClose={() => setChoosing(false)}>
          {paid && <ComposioWalletNote name={name} />}
          <ul className="fc-ways">
            {ways.map(({ label, note: about, href, press }) => (
              <li key={label}>
                <p>{about}</p>
                {href ? <Cushion asChild tone="navy" size="control"><a href={href} target="_blank" rel="noreferrer">{label}</a></Cushion>
                  : <Cushion type="button" tone="navy" size="control" disabled={!revision} onClick={press}>{label}</Cushion>}
              </li>
            ))}
          </ul>
        </HarborDialog>
      )}
    </>
  );
}

function LoginTile({ campaignId, login }: { campaignId: string; login: CampaignAppLogin }) {
  const [open, setOpen] = useState(false);
  const router = useRouter();
  const done = !needsAppLogin(login);
  const host = appHost(login.url);
  return (
    <>
      <Tile logo={<KeyRound size={24} strokeWidth={1.8} aria-hidden="true" />} name={host} done={done}
        note={login.saved ? login.saved.identifier : login.noSignIn ? "Opens without a sign-in" : "A test account, so the team can open it."}
        action={{ label: "Add", press: () => setOpen(true) }} />
      {open && (
        <HarborDialog title={`A test account for ${host}`} description={`${login.why || "OMA opens your product."} Use an account with sample data, not your own.`} onClose={() => setOpen(false)}>
          <AppLoginAsk campaignId={campaignId} login={login} update={updateAppLoginAction} onDone={() => { setOpen(false); router.refresh(); }} />
        </HarborDialog>
      )}
    </>
  );
}

function BadgeTile({ campaignId, badges: { mode, chosen }, revision, onSaved }: { campaignId: string; badges: Badges; revision?: string; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(chosen);
  const [result, save, pending] = useActionState(async (before: { error?: string; saved?: boolean }, form: FormData) => {
    const now = await saveBadgeChoiceAction(campaignId, before, form);
    if (now.saved) {
      setOpen(false);
      onSaved();
    }
    return now;
  }, {});
  return (
    <>
      <Tile logo={<BadgeCheck size={24} strokeWidth={1.8} aria-hidden="true" />} name="Directory badges" done={Boolean(chosen)}
        note={chosen ? badgeChoices[chosen].label : "Some directories ask for their badge on your site."} action={{ label: "Choose", press: () => setOpen(true) }} />
      {open && (
        <HarborDialog title="Directory badges" description={badgeQuestion} onClose={() => setOpen(false)} busy={pending}>
          <form action={save} className="badge-form">
            <input type="hidden" name="revision" value={revision ?? ""} />
            <input type="hidden" name="mode" value={mode} />
            <BadgeOptions value={value} onChange={setValue} disabled={pending} />
            <Cushion type="submit" tone="navy" size="control" disabled={pending || !value || !revision}>{pending ? "Saving…" : "Save"}</Cushion>
            {result.error && !pending && <p className="fc-problem" role="alert">{result.error}</p>}
          </form>
        </HarborDialog>
      )}
    </>
  );
}
