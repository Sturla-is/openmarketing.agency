/**
 * A campaign's Assets tab: everything its agents made, shown the way it will look. The types down the side keep
 * their counts, empty ones too, so the owner sees what the campaign hasn't made yet; each card opens the asset's page.
 * A note the agents keep, such as the scout's trends, has no page of its own and opens here.
 */

"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { ArrowLeft } from "lucide-react";

import { MarkdownContent } from "@/components/documents/workspace-document";
import { LocalDate } from "@/components/shared/local-time";
import { assetTypes, tabLabels, typeLabels, type AssetType, type LibraryAsset } from "@/lib/publications/asset-library";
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

export function CampaignAssets({ assets, error }: { assets: LibraryAsset[]; error?: string }) {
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
      {error ? <p role="alert" className="cmp-problem">{error}</p> : (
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
                {!assets.length ? "Nothing yet. What the agents make for this campaign shows here, newest first."
                  : open === "all" ? `${things(assets.length)} the agents made for this campaign, newest first.`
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
