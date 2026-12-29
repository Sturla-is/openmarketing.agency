/**
 * A campaign's connections on its Setup tab: each tool with how it's connected, and a way to add more. It shows the
 * campaign's shared tools state (`useCampaignToolsState`), which also syncs saved changes once every tool is connected.
 */

"use client";

import { useRef, useState, type CSSProperties } from "react";
import { useSearchParams } from "next/navigation";
import { Info } from "lucide-react";
import { reuseCampaignToolAction, updateCampaignToolAction } from "@/app/actions/workspace";
import { CampaignIntegrationRow } from "@/components/campaigns/campaign-integration-row";
import { CampaignToolPicker } from "@/components/campaigns/campaign-tool-picker";
import { SetupSyncNotice } from "@/components/campaigns/campaign-tool-sync";
import { SuggestedTools } from "@/components/campaigns/campaign-suggested-tools";
import { Cushion } from "@/components/design-system";
import { ToolLogo } from "@/components/campaigns/tool-logo";
import { askedTools, connectParam, toolConnected } from "@/lib/campaigns/campaign-tools-view";
import { toolGroups, ungroupedTools, type ToolGroup } from "@/lib/campaigns/tool-groups";
import { useCampaignToolsContext } from "@/lib/campaigns/use-campaign-tools-state";
import type { CampaignToolsStatus } from "@/lib/campaigns/use-campaign-tools";
import type { CampaignConfigurationResult, CampaignToolConnections, SavedCampaign, ToolIntegration } from "@/lib/server/agent/agent-workspace";
import { SectionSkeleton } from "@/components/shared/skeleton-parts";

export function CampaignTools({ campaign, disabled }: { campaign: SavedCampaign; disabled: boolean }) {
  const tools = useCampaignToolsContext();
  if (!tools) throw new Error("CampaignTools needs the campaign's tools state.");
  // While a sync runs, the tools stay as they are, so the agents get what the person sees.
  return <CampaignIntegrations campaign={campaign} status={tools.status} disabled={disabled || tools.applying}
    refresh={tools.refresh} expectSignIn={tools.expectSignIn} />;
}

const nameList = new Intl.ListFormat("en-GB", { type: "conjunction" });

/** What a group of alternatives still asks for: one of them until one is connected, and nothing when it is optional. */
function groupLine({ needed, rows }: ToolGroup, status: CampaignToolConnections) {
  if (needed === "none") return "Optional.";
  return rows.some((row) => toolConnected(row, status)) ? "You can connect more, or skip the rest." : "Connect one or more. You can skip the rest.";
}

export function CampaignIntegrations({ campaign, status, disabled, refresh, expectSignIn }: {
  campaign: SavedCampaign;
  status: CampaignToolsStatus;
  disabled: boolean;
  refresh: (fresh?: boolean) => void;
  expectSignIn?: () => void;
}) {
  const { data, error, loading } = status;
  const rows = data?.integrations ?? [];
  const revision = data?.revision ?? campaign.configuration?.revision;
  const started = campaign.installationState === "installed";
  const waiting = rows.some(({ applied }) => !applied);
  const busy = disabled || loading || Boolean(error);
  const [adding, setAdding] = useState(false);
  const canAdd = !busy && Boolean(data?.revision) && !campaign.integrationConfigInvalid;
  // A card's Connect link names the tools it waits for; one the campaign doesn't have yet is offered here to add.
  const query = useSearchParams();
  const asked = data ? askedTools(data, connectParam(query?.get("connect"))) : [];
  const alone = data ? ungroupedTools(data) : [];
  const groups = data ? toolGroups(data) : [];
  // An alternative the owner hasn't connected isn't one the campaign uses.
  const used = data ? rows.filter((row) => alone.includes(row) || toolConnected(row, data)) : [];
  const list = (tools: ToolIntegration[], status: CampaignToolConnections) => (
    <ul className="set-list">
      {tools.map((row) => <CampaignIntegrationRow key={row.id} row={row} campaignId={campaign.id}
        revision={revision} status={status} disabled={busy} refresh={refresh} expectSignIn={expectSignIn} />)}
    </ul>
  );

  return (
    <section className="set-section set-card" aria-labelledby="set-connections">
      <div className="set-card-top">
        <div className="set-head">
          <h2 id="set-connections" className="cmp-h2">Connections</h2>
          {used.length > 0 && <span>This campaign uses {nameList.format(used.map(({ name }) => name))}.</span>}
        </div>
        {/* Adding is the section's own action, so it sits in its header rather than under every tool. */}
        <button type="button" className="set-soft" disabled={!canAdd} aria-expanded={adding} onClick={() => setAdding(!adding)}>
          {adding ? "Done" : "Add tool"}
        </button>
      </div>
      {adding && <CampaignToolPicker campaignId={campaign.id} revision={data?.revision}
        added={new Set(rows.map(({ id }) => id))} disabled={!canAdd} hostKeys={data?.hostKeys} onAdded={refresh} onClose={() => setAdding(false)} />}
      {campaign.integrationConfigInvalid && <p role="alert" className="cmp-problem">
        Ask campaign chat to check the saved tool configuration before syncing or starting.
      </p>}
      {error && <p role="alert" className="cmp-problem">{error}</p>}
      {loading && !data && <SectionSkeleton label="Checking tool connections…" count={3} />}
      {asked.length > 0 && data?.revision && (
        <ul className="set-list" aria-label="Tools the agents asked for">
          {asked.map((tool) => <AskedTool key={tool.id} tool={tool} campaignId={campaign.id} revision={data.revision!}
            disabled={!canAdd} refresh={refresh} />)}
        </ul>
      )}
      {alone.length > 0 && data && list(alone, data)}
      {data && groups.map((group) => (
        <div key={group.id} className="set-group" role="group" aria-labelledby={`set-group-${group.id}`}>
          <h3 id={`set-group-${group.id}`} className="set-overline">{group.name}</h3>
          <p className="set-fine">{groupLine(group, data)}</p>
          {list(group.rows, data)}
        </div>
      ))}
      {data?.integrations && !rows.length && !error && !campaign.integrationConfigInvalid
        && <p className="cmp-note">This campaign doesn’t use any tools yet.</p>}
      {started && <SetupSyncNotice />}
      {!started && waiting && <p className="set-fine">Changes reach the agents when the campaign starts.</p>}
      {rows.some(({ binding }) => binding?.source === "composio") && <p className="set-note">
        <Info size={14} strokeWidth={2} aria-hidden="true" />Composio uses a shared router, so it can reach apps beyond the ones listed here.
      </p>}
      <div className="set-more">
        <button type="button" className="set-quiet" disabled={loading} onClick={() => refresh(true)}>
          {loading && data ? "Checking…" : "Check again"}
        </button>
      </div>
      {data && <SuggestedTools campaignId={campaign.id} revision={data.revision} added={rows.map(({ name }) => name)}
        disabled={!canAdd} onAdded={refresh} />}
    </section>
  );
}

/**
 * A tool an agent asked for that the campaign doesn't have yet, while another campaign or OMA connects it: the person
 * adds it reusing that connection, or adds it to connect another account on its own row. Nothing is added by itself.
 */
function AskedTool({ tool, campaignId, revision, disabled, refresh }: {
  tool: ReturnType<typeof askedTools>[number]; campaignId: string; revision: string; disabled: boolean;
  refresh: (fresh?: boolean) => void;
}) {
  const [pending, setPending] = useState<string>();
  const [error, setError] = useState<string>();
  const saving = useRef(false);
  const { name, choices } = tool;

  async function run(key: string, send: () => Promise<CampaignConfigurationResult>) {
    if (disabled || saving.current) return;
    saving.current = true;
    setPending(key);
    setError(undefined);
    try {
      const result = await send();
      if (result.staged) refresh();
      else setError(result.error ?? `Couldn’t add ${name}. Try again.`);
    } catch {
      setError(`Couldn’t add ${name}. Try again.`);
    } finally {
      saving.current = false;
      setPending(undefined);
    }
  }
  const addOnly = () => run("add", () => updateCampaignToolAction(campaignId, tool.id, "add", revision));
  const ring = <span className="ds-ring" style={{ "--ring-size": "16px" } as CSSProperties} aria-hidden="true" />;

  return (
    <li className="set-tool" data-state="missing">
      <div className="set-row">
        <span className="set-logo"><ToolLogo row={tool} letterClass="set-letter" /></span>
        <span className="set-text">
          <strong>{name}</strong>
          <span>The agents asked for {name}. {choices[0]?.note ?? `Add ${name} to connect it here.`}
            {choices.length > 0 && !tool.composioReuse && <> <button type="button" className="set-quiet set-other"
              disabled={disabled || Boolean(pending)} title={`Add ${name}, then connect another account on its row`}
              onClick={() => void addOnly()}>Connect another account</button></>}</span>
        </span>
        <span className="set-status" data-state="missing"><i aria-hidden="true" />Not added</span>
        <span className="set-actions">
          {choices.length ? choices.map((choice, index) => (
            <Cushion key={choice.label} type="button" tone="navy" className="set-go" disabled={disabled || Boolean(pending)}
              title={choice.label} aria-label={choice.label}
              onClick={() => void run(`use-${index}`, () => reuseCampaignToolAction(campaignId, tool.id, choice.binding, revision))}>
              {pending === `use-${index}` ? ring : choice.button}
            </Cushion>
          )) : (
            <Cushion type="button" tone="navy" className="set-go" disabled={disabled || Boolean(pending)} onClick={() => void addOnly()}>
              {pending === "add" ? ring : `Add ${name}`}
            </Cushion>
          )}
        </span>
      </div>
      {error && <p className="ds-problem" role="alert">{error}</p>}
    </li>
  );
}
