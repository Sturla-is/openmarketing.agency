/**
 * A campaign's Assets tab: everything its agents made, shown the way it will look. The types down the side keep
 * their counts, empty ones too, so the owner sees what the campaign hasn't made yet; each card opens the asset's page.
 * A note the agents keep, such as the scout's trends, has no page of its own and opens here. Before the first asset
 * there is nothing to choose from, so the tab says who is making it, or when assets come.
 */

"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ArrowLeft } from "lucide-react";

import { useCampaignFeed } from "@/components/campaigns/use-campaign-feed";
import { agents as mascots, teamAgents } from "@/components/design-system";
import { MarkdownContent } from "@/components/documents/workspace-document";
import { LocalDate } from "@/components/shared/local-time";
import { assetMaker } from "@/lib/campaigns/campaign-agents";
import { assetTypes, tabLabels, typeLabels, type AssetType, type LibraryAsset } from "@/lib/publications/asset-library";
import { agentRole } from "@/lib/onboarding/onboarding-progress";
import type { CampaignProgressSnapshot } from "@/lib/server/campaigns/campaign-progress";
import { campaignAssetsPath, previewPath } from "@/lib/shared/console-links";

import { AssetThumb, seconds } from "@/app/(console)/(workspace)/previews/asset-parts";

type Filter = AssetType | "all";

const newest = (a: LibraryAsset, b: LibraryAsset) => (seconds(b.createdAt) ?? 0) - (seconds(a.createdAt) ?? 0);
const isFilter = (value: string | null): value is Filter => value === "all" || assetTypes.some((type) => type === value);
const things = (count: number) => (count === 1 ? "1 thing" : `${count} things`);

function AssetCard({ asset, type }: { asset: LibraryAsset; type?: AssetType }) {
  const made = seconds(asset.createdAt);
  return (
    <li>
      <Link href={asset.note === undefined ? previewPath(asset.campaign, asset.name) : campaignAssetsPath(asset.campaign, { type, note: asset.name })} className="cas-card">
        <span className="cas-pic" data-type={asset.type}>
          <AssetThumb asset={asset} />
          <span className="cas-type">{asset.kind ?? typeLabels[asset.type]}</span>
        </span>
        <span className="cas-body">
          <strong>{asset.title}</strong>
          <span className="cas-row">
            {asset.status && <span className="cas-status" data-tone={asset.status.tone}>{asset.status.text}</span>}
            {made !== undefined && <span className="cas-date"><LocalDate at={made} /></span>}
          </span>
        </span>
      </Link>
    </li>
  );
}

function AssetNote({ asset, type }: { asset: LibraryAsset; type?: AssetType }) {
  const changed = seconds(asset.createdAt);
  return (
    <section className="cas" aria-labelledby="cas-h">
      <Link href={campaignAssetsPath(asset.campaign, { type })} className="cas-back"><ArrowLeft size={14} strokeWidth={2.4} aria-hidden="true" />Assets</Link>
      <header className="cas-head">
        <h2 id="cas-h">{asset.title}</h2>
        {changed !== undefined && <p>Updated <LocalDate at={changed} /></p>}
      </header>
      <MarkdownContent text={asset.note ?? ""} className="cas-note" />
    </section>
  );
}

/** Whose work an empty tab waits for. */
type AssetTeam = {
  campaign: string;
  /** The campaign's agents, the lead first. */
  ids: string[];
  lead?: string;
  state: "running" | "paused" | "not started";
  /** The campaign's board as the page read it. */
  board?: CampaignProgressSnapshot["board"];
};

const whenAssetsCome: Record<AssetTeam["state"], string> = {
  running: "Images, videos, pages and docs show here as soon as an agent makes them.",
  paused: "This campaign is paused. What its agents make shows here once it runs again.",
  "not started": "What its agents make shows here once the campaign starts.",
};

/** The empty tab: who is making the first asset, or when assets come. It follows the board while it is open. */
function FirstAsset({ campaign, ids, lead, state, board: read }: AssetTeam) {
  const router = useRouter();
  const progress = useCampaignFeed<CampaignProgressSnapshot>(`/api/campaigns/${encodeURIComponent(campaign)}/progress`, 0);
  const board = progress?.data?.board ?? read;
  const maker = assetMaker(board, lead);
  const done = board?.state === "ready" ? board.tasks.filter(({ status }) => status === "done").length : undefined;
  const seen = useRef(done);
  useEffect(() => {
    // A task that is over may have made the first asset, which then takes this place.
    if (done !== undefined && seen.current !== undefined && done > seen.current) router.refresh();
    seen.current = done ?? seen.current;
  }, [done, router]);
  // The face it has on the Agents tab, where no two agents look alike.
  const face = maker && teamAgents(ids.map((id) => ({ role: agentRole(id), lead: id === lead })))[ids.indexOf(maker.agent)];
  return (
    <div className="cas-first" role="status">
      {/* eslint-disable-next-line @next/next/no-img-element -- the mascot from public/ */}
      {face && <img src={mascots[face].src ?? undefined} alt="" />}
      <h3>{maker?.words ?? "No assets yet"}</h3>
      <p>{maker ? "It shows here as soon as it’s ready." : whenAssetsCome[state]}</p>
    </div>
  );
}

export function CampaignAssets({ assets, error, team }: { assets: LibraryAsset[]; error?: string; team: AssetTeam }) {
  // The open type lives in the link, so Back and a shared link keep it.
  const query = useSearchParams();
  const asked = query.get("type");
  const [open, setOpen] = useState<Filter>(isFilter(asked) ? asked : "all");
  const sorted = [...assets].sort(newest);
  const shown = open === "all" ? sorted : sorted.filter(({ type }) => type === open);

  const type = open === "all" ? undefined : open;
  const note = assets.find((asset) => asset.note !== undefined && asset.name === query.get("note"));
  if (note) return <AssetNote asset={note} type={type} />;

  function choose(next: Filter) {
    setOpen(next);
    const link = new URLSearchParams(window.location.search);
    if (next === "all") link.delete("type");
    else link.set("type", next);
    window.history.replaceState(null, "", `${window.location.pathname}?${link}`);
  }

  return (
    <section className="cas" aria-labelledby="cas-h">
      <header className="cas-head">
        <h2 id="cas-h">Assets</h2>
        <p>Everything your agents made, shown the way it will look. Your own logos and files live in <Link href="/brand">Brand</Link>.</p>
      </header>
      {error ? <p role="alert" className="cmp-problem">{error}</p> : !assets.length ? <FirstAsset {...team} /> : (
        <div className="cas-library">
          <nav className="cas-types" aria-label="Asset types">
            {(["all", ...assetTypes] as Filter[]).map((type) => (
              <button key={type} type="button" className="cas-type-item" aria-pressed={open === type} onClick={() => choose(type)}>
                {type === "all" ? "All" : tabLabels[type]} ({type === "all" ? assets.length : assets.filter((asset) => asset.type === type).length})
              </button>
            ))}
          </nav>
          <div className="cas-pane">
            <div className="cas-pane-head">
              <h3>{open === "all" ? "All assets" : tabLabels[open]}</h3>
              <p>
                {open === "all" ? `${things(assets.length)} the agents made for this campaign, newest first.`
                  : shown.length ? `${shown.length} ${(shown.length === 1 ? typeLabels : tabLabels)[open].toLowerCase()}, newest first.` : "Nothing here yet."}
              </p>
            </div>
            {shown.length > 0 && <ul className="cas-grid">{shown.map((asset) => <AssetCard key={asset.name} asset={asset} type={type} />)}</ul>}
          </div>
        </div>
      )}
    </section>
  );
}
