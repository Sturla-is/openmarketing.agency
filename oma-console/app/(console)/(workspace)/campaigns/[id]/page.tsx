import { Suspense } from "react";
import { cookies } from "next/headers";
import { after } from "next/server";
import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { updateCampaignPublicationAction } from "@/app/actions/workspace";
import { campaignWord } from "@/app/onboarding/campaign-look";
import { CampaignDetail } from "@/components/campaigns/campaign-detail";
import { hostSuppliesKeys } from "@/lib/server/settings/host-keys";
import { CampaignInstructions } from "@/components/campaigns/campaign-instructions";
import { CampaignAssets } from "@/components/campaigns/campaign-assets";
import { CampaignOverviewPanel } from "@/components/campaigns/campaign-overview";
import { campaignBrandMarks } from "@/components/brand/brand-assets";
import { BrandMarks } from "@/components/brand/brand-mark";
import { CampaignAgentsPanel } from "@/components/campaigns/campaign-agents";
import { CampaignPlan } from "@/components/campaigns/plan/campaign-plan";
import type { ConversationParams } from "@/app/(console)/@conversation/conversation";
import { campaignAgentIds, campaignLifecycleLabel, CampaignOverview } from "@/components/documents/workspace-records";
import { agentRole } from "@/lib/campaigns/agent-name";
import { agentLabel } from "@/lib/campaigns/campaign-agents";
import { requireUser } from "@/lib/auth/dal";
import { listingAsk, publicationIssues, unseenBlockers, waitingForYou } from "@/lib/campaigns/campaign-overview";
import { publicationNames } from "@/lib/campaigns/work-words";
import { appLoginProblem, needsAppLogin, needsBadgeChoice, missingNeeds, needsConnectStep } from "@/lib/campaigns/campaign-tools-view";
import { campaignPath, campaignSetupPath } from "@/lib/shared/console-links";
import { listCampaignPublications, type CampaignPublication } from "@/lib/server/publications/agent-publications";
import { loadAssetLibrary } from "@/lib/server/publications/asset-library";
import { listPreviews } from "@/lib/server/publications/previews";
import { readDocumentLayout } from "@/lib/server/documents/document-layout";
import { planLayoutMessage } from "@/lib/campaigns/plan-layout";
import { readCampaignTasks } from "@/lib/server/campaigns/blocked-tasks";
import { withCampaignTones } from "@/lib/server/campaigns/campaign-tones";
import { campaignOutput, numbersStart } from "@/lib/results/campaign-output";
import { startMissingDashboards } from "@/lib/server/results/analytics";
import { readCampaignProgress } from "@/lib/server/campaigns/campaign-progress";
import { readCampaignWork } from "@/lib/server/results/campaign-work";
import { toolsLaterCampaigns, toolsLaterCookie } from "@/lib/campaigns/tools-later";
import { starterRules } from "@/lib/onboarding/starter-rules";
import {
  loadAgentWorkspace, readCampaignInstructions, readCampaignKanbanStatus, refreshCampaignToolConnections, workspaceId,
  WorkspaceRequestError, type CampaignInstructions as CampaignInstructionsRecord,
} from "@/lib/server/agent/agent-workspace";
import "@/components/campaigns/app-login.css";
import "@/components/campaigns/badge-choice.css";
import "@/components/campaigns/campaign-pages.css";
import "@/components/campaigns/campaign-tool-picker.css";
import "@/components/campaigns/composio-wallet-note.css";
import "@/components/campaigns/tool-account.css";
import "@/components/publications/native-preview.css";
import "../../previews/previews.css";
import "@/components/campaigns/plan/plan-flow.css";
import "@/components/campaigns/plan/plan-page.css";
import "@/components/documents/workspace-document.css";
import "@/components/apps/apps-manager.css";
import "@/components/publications/block-questions-form.css";
import "@/components/publications/task-thread.css";
import { CampaignSkeleton } from "@/components/shell/page-skeletons";
import "./campaign.css";
import { plain } from "@/lib/server/desktop/plain";
import { Problem } from "@/components/shell/still-starting";

type Props = {
  params: Promise<{ id: string }>;
  /** The chat's own parameters, `ask`: a draft to open the chat on, and `view`: the open tab. */
  searchParams: Promise<Awaited<ConversationParams> & { ask?: string | string[]; view?: string | string[] }>;
};

export default function Page(props: Props) {
  return <Suspense fallback={<CampaignSkeleton />}><Detail {...props} /></Suspense>;
}

async function Detail({ params, searchParams }: Props) {
  const { id } = await params;
  if (!workspaceId.safeParse(id).success) notFound();
  const { ask, view } = await searchParams;
  const user = await requireUser();
  // Refreshing saves Composio for a toolkit that already works, such as one that needs no sign-in, so it runs before
  // the campaign is read and the page gets the revision that includes that choice.
  const tools = await refreshCampaignToolConnections(id).catch(() => undefined);
  const later = toolsLaterCampaigns((await cookies()).get(toolsLaterCookie)?.value).includes(id);

  const { records: loaded, error } = await loadAgentWorkspace();
  const records = loaded && withCampaignTones(loaded);
  const saved = records?.campaigns.find((item) => item.id === id);
  if (!saved || !records) {
    if (!error) notFound();
    return (
      <div className="agent-playbook-page campaign-page">
        <Link className="back-link" href="/campaigns"><ArrowLeft size={14} aria-hidden="true" /> Campaigns</Link>
        <header className="campaign-heading"><h1>Campaign unavailable</h1></header>
        <Problem error={error}><p className="form-error" role="alert">{error}</p></Problem>
      </div>
    );
  }

  // An idea of the onboarding plan, or one whose own plan is still being written, goes on in the setup chat.
  if (saved.setup && saved.installationState !== "installed") redirect(campaignSetupPath(id));

  // Before it first starts, the connect step stands in front of the campaign while a tool isn't connected, until the
  // person chooses to continue without it. A started campaign, running or paused, always opens.
  const started = saved.installationState === "installed";
  // Its dashboard is designed as soon as its plan exists, so Results is ready when the owner opens it.
  if (started) after(() => startMissingDashboards(user.id, [id]));
  if (tools && needsConnectStep({
    started, later, unconnected: missingNeeds(tools).length, appLogin: needsAppLogin(saved.appLogin),
    badges: needsBadgeChoice(saved.configuration),
  })) redirect(`/campaigns/${id}/connect`);

  const [kanban, published, found, instructions, library, assetCount, work] = await Promise.all([
    readCampaignKanbanStatus(saved), readPublications(saved.id), readCampaignTasks(saved),
    // Read only while its tab is open: the other tabs don't show the text.
    view === "instructions" ? readInstructions(saved.id) : undefined,
    // The assets themselves load only on their tab; the other tabs need only their count for the tab's badge.
    view === "assets" ? readAssets(saved.id) : undefined,
    view === "assets" ? undefined : listPreviews(saved.id).then((previews) => previews.length + (saved.trends ? 1 : 0), () => undefined),
    // Results tells from it whether anything is out yet, which its numbers wait for.
    view === "analytics" ? readCampaignWork(saved.id).catch(() => null) : undefined]);
  // A blocked delivery card whose publication the Overview lists already is that one problem, shown once.
  const blockers = { ...found, items: unseenBlockers(found.items, published.items) };
  const agents = campaignAgentIds(records, saved);
  const waiting = waitingForYou(published.items).length;
  // The Overview tab counts everything there that waits on the reviewer: the listings' details are one card in its deck.
  const attention = waiting + (listingAsk(published.items) ? 1 : 0) + blockers.items.length + blockers.more
    + publicationIssues(published.items).length + (appLoginProblem(saved.appLogin) ? 1 : 0);
  const running = campaignLifecycleLabel(saved) === "Running";
  // Its own colour, as on its Campaigns card.
  const { tone } = saved;
  // On the campaign's own pages an agent goes by its role: its saved name only adds the campaign's.
  const agentNames = Object.fromEntries(agents.map((id) => [id, agentLabel(id, saved.orchestrator)]));

  const posts = publicationNames(published.items);
  const word = campaignWord(saved.name, saved.description);
  const makes = campaignOutput(word, published.items);

  return (
    <CampaignDetail
      key={saved.id}
      campaign={saved}
      hostKeys={hostSuppliesKeys()}
      kanban={kanban}
      overview={<CampaignPlan campaign={saved} agentIds={agents} original={<CampaignOverview workspace={records} campaign={saved} />}
        planLayout={saved.plans.length ? readPlanLayout(user.id, saved) : undefined} />}
      agents={<CampaignAgentsPanel waiting={waiting} publications={posts}
        agents={agents.flatMap((agent) => records.agents.find(({ id, campaignId }) => id === agent && campaignId === saved.id) ?? [])}
        missing={agents.filter((agent) => !records.agents.some(({ id, campaignId }) => id === agent && campaignId === saved.id))}
        campaign={{
          id: saved.id, orchestrator: saved.orchestrator, running,
          approves: saved.mode !== "yolo",
          // Schedules belong to the campaign's own agents; its analyst's are managed for it.
          editable: saved.agentIds.filter((agent) => agent !== `${saved.id}__analyst`),
          scheduleNote: saved.installationState !== "installed" ? "This schedule will be used when the campaign starts."
            : saved.mode === "control" ? "Scheduled work is on hold in Control mode."
              : saved.lifecycleState === "paused" ? "Scheduled work stays paused until the campaign resumes." : undefined,
        }} />}
      dashboard={<BrandMarks marks={campaignBrandMarks(records)} campaign={saved.id}><CampaignOverviewPanel campaignId={saved.id} publications={published.items} publicationsError={published.error}
        running={running} approves={saved.mode !== "yolo"}
        missingTools={tools ? missingNeeds(tools) : []}
        connectHref={started ? campaignPath(saved.id, "tools") : `/campaigns/${saved.id}/connect`}
        appLogin={saved.appLogin && { login: saved.appLogin,
          href: started ? `${campaignPath(saved.id, "settings")}#app-sign-in` : `/campaigns/${saved.id}/connect` }}
        agents={agentNames} update={updateCampaignPublicationAction} askDraft={typeof ask === "string" ? ask : undefined}
        blockers={blockers} taskCounts={kanban} campaignName={saved.name}
        look={{ word, tone }}
        team={{ lead: saved.orchestrator,
          ids: [...agents.filter((agent) => agent === saved.orchestrator), ...agents.filter((agent) => agent !== saved.orchestrator)] }} /></BrandMarks>}
      agentNames={agentNames}
      publicationNames={posts}
      // Kept mounted across saves, undos and applies, so the history's open versions and its notice survive the refresh.
      instructions={instructions && <CampaignInstructions key={instructions.saved ? "saved" : "error"}
        campaignId={saved.id} instructions={instructions.saved} error={instructions.error} rules={starterRules(saved)}
        team={[...agents.filter((agent) => agent === saved.orchestrator), ...agents.filter((agent) => agent !== saved.orchestrator)]
          .map((agent) => ({ name: agentNames[agent], role: agentRole(agent), lead: agent === saved.orchestrator }))} />}
      results={{ makes, numbersStart: work && !published.error ? numbersStart(makes, published.items, work) : undefined }}
      assets={library && <CampaignAssets assets={library.assets} error={library.error} team={{
        campaign: saved.id, lead: saved.orchestrator, board: library.board,
        ids: [...agents.filter((agent) => agent === saved.orchestrator), ...agents.filter((agent) => agent !== saved.orchestrator)],
        state: running ? "running" : started ? "paused" : "not started" }} />}
      assetCount={library ? library.assets.length : assetCount}
      tone={tone}
      waiting={attention}
      tools={tools}
    />
  );
}

/** The campaign's newest publications, for what's waiting on the reviewer. A failed read shows, without hiding the page. */
async function readPublications(id: string): Promise<{ items: CampaignPublication[]; error?: string }> {
  try {
    return { items: (await listCampaignPublications(id, undefined, 50)).publications };
  } catch (error) {
    const old = error instanceof WorkspaceRequestError && error.status === 404 && error.message === "Unknown workspace request.";
    return { items: [], error: plain(old ? "Reviewing drafts here needs a newer oma-agent." : "Couldn’t load the drafts waiting for you. Refresh to try again.", error) };
  }
}

/** The campaign's assets for the Assets tab. While there are none, its board tells who is making the first. */
async function readAssets(id: string) {
  const library = await loadAssetLibrary(id);
  return { ...library, board: library.assets.length ? undefined : (await readCampaignProgress(id).catch(() => undefined))?.board };
}

/** The owner's instructions for the Instructions tab. A failed read shows its reason in the tab. */
async function readInstructions(id: string): Promise<{ saved?: CampaignInstructionsRecord; error?: string }> {
  try {
    return { saved: await readCampaignInstructions(id) };
  } catch (error) {
    return { error: error instanceof WorkspaceRequestError ? error.message : plain("Couldn’t load the campaign’s instructions.", error) };
  }
}

/** The saved arrangement of the campaign's whole plan. Without the layout store the plan still shows, unarranged. */
function readPlanLayout(userId: string, campaign: Parameters<typeof planLayoutMessage>[0]) {
  try {
    const { contentHash, generating, layout } = readDocumentLayout(userId, planLayoutMessage(campaign), "plan");
    // The page needs the program only, never the prompts that made it.
    return { contentHash, generating, layout: layout && { source: layout.source, generatedAt: layout.generatedAt } };
  } catch {
    return undefined;
  }
}
