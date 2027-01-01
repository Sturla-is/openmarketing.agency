/** The campaigns page: every saved campaign as a card, filtered by whether it's running and found by search. */

"use client";

import { useActionState, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, Bot, ChevronRight, ClipboardList, Info, Link2, Pause, Play } from "lucide-react";

import type { changeCampaignRunAction } from "@/app/actions/workspace";
import { campaignWord } from "@/app/onboarding/campaign-look";
import { CampaignStateTag } from "@/components/campaigns/campaign-state";
import { Cushion, agents as mascots, teamAgents, type HarborTone } from "@/components/design-system";
import { useStartChat } from "@/components/chat/ask-oma";
import { OmaIcon } from "@/components/shared/oma-icons";
import { SearchField } from "@/components/shared/search-field";
import { useDesktopMode, usePlainWords } from "@/components/shell/desktop-mode";
import { StillStarting } from "@/components/shell/still-starting";
import { tasksDone } from "@/lib/campaigns/campaign-task-groups";
import { campaignTone } from "@/lib/campaigns/campaign-tone";
import { newCampaignPath, newCampaignTopic } from "@/lib/campaigns/new-campaign";
import { approvalsPath, campaignSetupPath } from "@/lib/shared/console-links";
import { platformName, platformTile } from "@/lib/brand/platform-look";
import { ToolLogo } from "@/components/campaigns/tool-logo";
import { useOnboardingProgress } from "@/components/campaigns/use-onboarding-progress";
import type { CampaignKanbanStatus, SavedCampaign, ToolIntegration } from "@/lib/server/agent/agent-workspace";
import type { OnboardingProgress } from "@/lib/server/onboarding/onboarding-progress";

export type SavedCampaignSummary = {
  id: string;
  name: string;
  description: string;
  /** Its own colour, which no other campaign has. */
  tone?: HarborTone;
  /** What the owner must know before they start it, such as a play that needs a large model. */
  notice?: string;
  agentCount: number;
  /** Its agents' roles with the lead first, such as ["Team lead", "Outreach researcher"], as onboarding's plan shows them. */
  team?: string[];
  /** Every tool the campaign uses, such as Reddit or DataForSEO, as its Tools tab lists them. */
  tools?: Pick<ToolIntegration, "id" | "name" | "composio">[];
  /** Platforms its posts went to that aren't among its tools, such as ["instagram"], from its saved publications. */
  channels?: string[];
  /** The lifecycle label: Running, Paused, Pausing…, Draft, Idea, Being set up or Setup incomplete. */
  status: string;
  installed: boolean;
  /** The configuration revision a pause or resume must name; absent when the campaign can't be changed here. */
  revision?: string;
  /** Its tool settings need fixing before it can start. */
  blocked: boolean;
  /** How far the setup of a campaign of the onboarding plan is, until it first runs; `idea` while nobody picked it. */
  setup?: SavedCampaign["setup"];
  kanban?: CampaignKanbanStatus;
  /** A task, a draft or a stuck post of it waits for the owner, so it comes before the others. */
  waits?: boolean;
  playbook?: { id: string; name: string };
  brand?: { id: string; name: string };
};

type Filter = "all" | "running" | "paused";
type Draft = "preparing" | "briefed" | "waiting";
const draftText: Record<Draft, string> = {
  preparing: "OMA is setting this campaign up.",
  briefed: "It's set up and starts with the other campaigns.",
  waiting: "Waiting its turn in setup.",
};
/** Pauses or resumes a campaign: the server action, passed down by the page. */
type ChangeRun = typeof changeCampaignRunAction;

/** The lifecycle labels of a campaign that can't run yet. */
const unready = ["Idea", "Being set up", "Setup incomplete"];

export function CampaignLibrary({ setup, onboarding, error, saved, needs, changeRun }: {
  setup?: { needsRetry: boolean };
  /** Onboarding is underway or just finished: mark which campaigns are still drafts. */
  onboarding?: boolean;
  error?: string;
  saved?: SavedCampaignSummary[];
  /** What each campaign that waits for the owner needs, such as "1 draft needs your OK", by its ID. It can come later. */
  needs?: Promise<ReadonlyMap<string, string>>;
  changeRun?: ChangeRun;
}) {
  const desktop = useDesktopMode();
  const startChat = useStartChat();
  /** Opens the chat at once; the link alone would wait for the page, and do nothing where the address has a new chat already. */
  function begin(event: { preventDefault: () => void }) {
    if (!startChat) return;
    event.preventDefault();
    startChat(newCampaignPath, newCampaignTopic);
  }
  // Kept here rather than read with `use`, which would make a refresh, as after Pause, wait for it too. What the last
  // read said stays until the next one is in.
  const [waiting, setWaiting] = useState<ReadonlyMap<string, string>>();
  useEffect(() => {
    let current = true;
    needs?.then((read) => { if (current) setWaiting(read); }, () => {});
    return () => { current = false; };
  }, [needs]);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const progress = useOnboardingProgress(Boolean(onboarding));
  const drafts = draftCampaigns(progress);
  const running = saved?.filter(({ status }) => status === "Running") ?? [];
  const words = query.trim().toLowerCase();
  // Running campaigns come first, and among them the ones that wait for the owner. The sort is stable, so the rest
  // keep the agent's saved order.
  // An idea, or a campaign still being set up, is neither running nor paused: it shows among all of them.
  const paused = (saved ?? []).filter(({ status }) => status !== "Running" && !unready.includes(status));
  const shown = (filter === "all" ? saved ?? [] : filter === "running" ? running : paused)
    .filter(({ name, description }) => !words || `${name} ${description}`.toLowerCase().includes(words))
    .sort((a, b) => Number(b.status === "Running") - Number(a.status === "Running")
      || Number(b.waits ?? false) - Number(a.waits ?? false));
  const tabs: { id: Filter; label: string; count: number }[] = [
    { id: "all", label: "My campaigns", count: saved?.length ?? 0 },
    { id: "running", label: "Running", count: running.length },
    { id: "paused", label: "Paused", count: paused.length },
  ];

  return (
    <div className="camp-page">
      <header className="camp-head">
        <div className="camp-title">
          <h1><OmaIcon name="railCampaigns" />Campaigns</h1>
          <p>See what’s running, explore campaign ideas, or start your own with OMA.</p>
        </div>
        <Link className="camp-new-button" href={newCampaignPath} scroll={false} onNavigate={begin}><OmaIcon name="plus" />New campaign</Link>
      </header>

      {setup && <ProjectSetup needsRetry={setup.needsRetry} />}

      {saved ? (
        <>
          {saved.length > 0 && (
            <div className="camp-toolbar">
              <div role="tablist" aria-label="Filter campaigns" className="camp-tabs">
                {tabs.map(({ id, label, count }) => (
                  <button key={id} type="button" role="tab" aria-selected={filter === id} aria-controls="campaign-cards"
                    data-empty={count === 0 || undefined} onClick={() => setFilter(id)}>
                    {label}<span className="camp-count">{count}</span>
                  </button>
                ))}
              </div>
              <SearchField label="Search campaigns" className="camp-search" placeholder="Search…" value={query}
                onChange={(event) => setQuery(event.target.value)} />
            </div>
          )}
          <div id="campaign-cards" className="camp-grid" role={saved.length ? "tabpanel" : undefined}>
            {shown.map((campaign) => (
              <CampaignCard key={campaign.id} campaign={campaign} need={waiting?.get(campaign.id)}
                reading={Boolean(needs) && !waiting} changeRun={changeRun} draft={draftOf(campaign, drafts)} />
            ))}
            {saved.length === 0 && <Link href={newCampaignPath} scroll={false} onNavigate={begin} className="camp-new">
              <span className="camp-new-icon"><OmaIcon name="plus" /></span>
              <span className="camp-new-label">New campaign</span>
              <span className="camp-new-hint">Tell Orca the goal. The agents plan the rest.</span>
            </Link>}
            {saved.length > 0 && shown.length === 0 && <p className="camp-none">
              {words ? `No campaign matches “${query.trim()}”.` : "No campaigns here yet."}</p>}
          </div>
        </>
      ) : desktop ? <StillStarting line={error} /> : (
        <div className="empty-state campaign-empty">
          <h3>Campaign workspace unavailable</h3>
          <p role={error ? "alert" : undefined}>{error ?? "Start the full Docker stack to access saved campaigns."}</p>
        </div>
      )}
    </div>
  );
}

/**
 * The campaigns OMA is still setting up, each with where it stands: being prepared now, briefed and waiting for the
 * install, or waiting its turn. The owner sets campaigns up one at a time, so each goes by its own setup: one that is
 * installed is no draft, whatever another one still waits for, and neither is one whose setup stopped. An older agent
 * names no picks and sets up the whole plan at once: there, every campaign is a draft until all of them are installed.
 * Undefined once onboarding has nothing left to prepare.
 */
export function draftCampaigns(progress: OnboardingProgress | undefined) {
  if (!progress || progress.phase === "saved") return undefined;
  const drafts = new Map<string, Draft>();
  if (progress.phase !== "launching") {
    for (const id of progress.campaignIds) drafts.set(id, "waiting");
    return drafts;
  }
  const briefed = new Map(progress.launch.steps.filter(({ campaignId }) => campaignId).map(({ campaignId, state }) => [campaignId!, state]));
  const picked = new Map(progress.setup.map(({ campaignId, state }) => [campaignId, state]));
  for (const id of progress.campaignIds) {
    const own = picked.get(id);
    if (picked.size && own !== "planning" && own !== "installing") continue;
    const installing = own ? own === "installing" : progress.launch.installing;
    const state = briefed.get(id);
    drafts.set(id, state === "running" || installing ? "preparing" : state === "done" ? "briefed" : "waiting");
  }
  return drafts;
}

/**
 * How far OMA is with a campaign that isn't ready yet. Its own record goes first: the progress is polled, and right
 * after coming back to the page it can still be from before the campaign was installed and started.
 */
export function draftOf({ id, setup, installed }: Pick<SavedCampaignSummary, "id" | "setup" | "installed">, drafts?: Map<string, Draft>) {
  return setup === "idea" || (installed && !setup) ? undefined : drafts?.get(id);
}

/** Every one of the campaign's agents as its mascot, overlapping, the lead first, each titled with its role. */
function MascotStack({ team }: { team: string[] }) {
  const faces = teamAgents(team.map((role, index) => ({ role, lead: index === 0 && /lead|orchestr/i.test(role) })));
  return (
    <span className="camp-mascots" role="img" aria-label={team.join(", ")}>
      {/* eslint-disable-next-line @next/next/no-img-element -- mascots from public/ */}
      {faces.map((face, index) => <img key={index} src={mascots[face].src ?? undefined} alt="" title={team[index]} width={26} height={26} />)}
    </span>
  );
}

export function CampaignCard({ campaign, need, reading, changeRun, draft }: {
  campaign: SavedCampaignSummary;
  /** What waits for the owner, in the words the Chat page's list has for it. */
  need?: string;
  /** That is still being read. */
  reading?: boolean;
  changeRun?: ChangeRun;
  draft?: Draft;
}) {
  const { id, name, description, notice, agentCount, team, tools = [], channels = [], status, kanban } = campaign;
  const empty = draft || (!tools.length && !channels.length);
  const tone = campaignTone(campaign);
  const running = status === "Running";
  // Until it first runs, it goes on in the setup chat.
  const setup = campaign.setup && campaignSetupPath(id);
  return (
    <article className="camp-card" data-tint={tone} data-draft={draft} data-status={running ? "running" : status.toLowerCase()}>
      <div className="camp-band">
        <span className="camp-word" aria-hidden="true">{campaignWord(name, description)}</span>
        {/* A campaign OMA is still setting up has a light passing over it. */}
        {draft && <span className="camp-shimmer" aria-hidden="true" />}
        <span className="sr-only">{draft ? "Being set up" : status}</span>
      </div>
      <div className="camp-body">
        <div className="camp-copy">
          <h3><Link href={setup && !campaign.installed ? setup : "/campaigns/" + id}>{name}</Link></h3>
          {description && <p className="camp-description">{description}</p>}
          {notice && <p className="camp-notice"><Info size={15} strokeWidth={2.4} aria-hidden="true" />{notice}</p>}
          <div className="camp-groups">
            <div className="camp-group">
              <span className="camp-label">TOOLS</span>
              <span className="camp-channels">
                {empty
                  ? [0, 1, 2].map((slot) => <span key={slot} className="camp-slot" aria-hidden="true" />)
                  : <>
                    {tools.map((tool) => (
                      <span key={tool.id} className="camp-tool" title={tool.name}>
                        <ToolLogo row={tool} letterClass="camp-tool-letter" /><span className="sr-only">{tool.name}</span>
                      </span>
                    ))}
                    {channels.map((platform) => (
                      // eslint-disable-next-line @next/next/no-img-element -- a platform tile from public/
                      <img key={platform} src={platformTile({ platform, kind: "post" })} alt={platformName(platform)} title={platformName(platform)}
                        width={24} height={24} />
                    ))}
                  </>}
                {!draft && empty && <span className="sr-only">No tools yet</span>}
              </span>
            </div>
            <div className="camp-group">
              <span className="camp-label">AGENTS</span>
              {team?.length ? <span className="camp-team"><MascotStack team={team} />
                <span className="sr-only">{team.length} {team.length === 1 ? "agent" : "agents"}</span></span>
                : <span className="camp-crew">{agentCount === 0 ? "No agents yet" : `${agentCount} ${agentCount === 1 ? "agent" : "agents"}`}</span>}
            </div>
          </div>
        </div>
        {draft && !setup ? (
          <p className="camp-foot camp-drafting" role="status" title={draftText[draft]}>
            <OmaIcon name="planning" className="camp-spin" />Drafting starts after setup
            <span className="sr-only">. {draftText[draft]} You can open it once it’s set up.</span>
          </p>
        ) : setup ? (
          <div className="camp-foot camp-foot-line">
            <Link className="camp-go" href={setup} aria-label={`${campaign.setup === "idea" ? "Set up" : "Continue setup of"} ${name}`}>
              {campaign.setup === "idea" ? "Set it up" : "Continue setup"}<OmaIcon name="arrowRight" /></Link>
            {campaign.setup === "idea" ? <span>An idea from your plan</span>
              : campaign.setup === "blocked" ? <CampaignStateTag state="needs" />
              : campaign.setup === "failed" ? <span>Setup stopped</span>
              : draft && <span className="camp-drafting" title={draftText[draft]}><OmaIcon name="planning" className="camp-spin" />Writing its plan</span>}
          </div>
        ) : (
          <div className="camp-foot">
            {/* Its place is kept until it's read, so the card doesn't grow under the pointer. */}
            {need ? <Link className="camp-needs" href={approvalsPath(id)}>
              <CampaignStateTag state="needs" /><span title={need}>{need}</span><ChevronRight size={14} aria-hidden="true" />
            </Link> : reading && campaign.waits && <span className="camp-needs" aria-hidden="true" />}
            <div className="camp-foot-line">
              <p className="camp-stands">
                {kanban && <strong>{kanban.state === "ready" ? tasksDone(kanban.counts) : kanbanMessages[kanban.state]}</strong>}
                {running && <span>{managing(team)}</span>}
              </p>
              {changeRun && campaign.revision ? <RunControl campaign={campaign} changeRun={changeRun} />
                : !running && <Link className="camp-go" href={"/campaigns/" + id}>Open campaign<OmaIcon name="arrowRight" /></Link>}
            </div>
          </div>
        )}
      </div>
    </article>
  );
}

/** "Team lead is managing Social writer, Scout and 1 more". */
function managing(team?: string[]) {
  if (!team?.length) return "OMA is running it";
  const [lead, ...rest] = team;
  if (!rest.length) return `${lead} is running it`;
  const named = rest.slice(0, 2);
  const more = rest.length - named.length;
  return `${lead} is managing ${more ? `${named.join(", ")} and ${more} more` : named.join(" and ")}`;
}

const kanbanMessages = {
  unconfigured: "No board configured", missing: "Board not found", ambiguous: "Board name matches multiple boards",
  unavailable: "Status unavailable",
};

/** Pause for a running campaign; Resume (or Start) for one that isn't. What went wrong shows under it, across the card. */
function RunControl({ campaign, changeRun }: { campaign: SavedCampaignSummary; changeRun: ChangeRun }) {
  const { id, status, installed, revision, blocked } = campaign;
  const [result, action, pending] = useActionState(changeRun.bind(null, id), {});
  const running = status === "Running";
  const pausing = status === "Pausing…";
  const Icon = running || pausing ? Pause : Play;
  if (!running && blocked && !pausing) {
    return <Link className="camp-go" href={`/campaigns/${id}?view=tools`}>Set up tools<OmaIcon name="arrowRight" /></Link>;
  }
  return (
    <>
      <form action={action}>
        <input type="hidden" name="revision" value={revision} />
        <input type="hidden" name="state" value={running ? "paused" : "resumed"} />
        <Cushion type="submit" tone="white" size="xs" disabled={pending || pausing}>
          <Icon size={13} strokeWidth={2.2} aria-hidden="true" />
          {pending ? (running ? "Pausing…" : "Starting…") : pausing ? "Pausing…" : running ? "Pause"
            : installed ? "Resume" : "Start your campaign"}
        </Cushion>
      </form>
      {result.error && !pending && <p className="camp-error" role="alert">{result.error}</p>}
    </>
  );
}

function ProjectSetup({ needsRetry }: { needsRetry: boolean }) {
  const say = usePlainWords();
  return (
    <section className="campaign-setup" aria-labelledby="campaign-setup-heading">
      <div>
        <h2 id="campaign-setup-heading">{needsRetry ? "Finish sending your project" : "Start with your project"}</h2>
        <p>{say(needsRetry
          ? "Your project links are saved. Reopen setup to send them to oma-agent."
          : "Share a website or GitHub repository so oma-agent has context to plan your campaigns.")}</p>
        <Cushion tone="navy" size="control" asChild><Link href="/onboarding">
          {needsRetry ? "Finish project setup" : "Set up your project"}<ArrowRight size={16} aria-hidden="true" />
        </Link></Cushion>
      </div>
      <ol aria-label="Campaign workflow">
        <li><Link2 size={18} aria-hidden="true" />{needsRetry ? "Project links saved" : "Share your project links"}</li>
        <li><ClipboardList size={18} aria-hidden="true" />Review the saved campaign plan</li>
        <li><Bot size={18} aria-hidden="true" />Configure agents and deploy</li>
      </ol>
    </section>
  );
}
