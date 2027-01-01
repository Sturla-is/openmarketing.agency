/**
 * Brand · Playbook: the strategy every campaign follows, all on one page with its parts listed beside it, and what each
 * campaign asks the owner first. `?section=` opens the page at one part; `?edit=1` opens the strategy's editor.
 */

import { Suspense, type ReactNode } from "react";
import Link from "next/link";

import { renderDocumentBlocks } from "@/components/documents/workspace-document";
import { WorkspaceRecordEditor } from "@/components/documents/workspace-record-editor";
import { approvalWords } from "@/lib/brand/brand-profile";
import { brandLook, inBrandWords } from "@/lib/brand/brand-look";
import { campaignPath } from "@/lib/shared/console-links";
import { parseWorkspaceDocument, type DocumentGroup } from "@/lib/documents/workspace-document";
import { BrandFrame, BrandMissing, CardHead, EditLink, loadBrandPage } from "../brand-page";
import "@/components/documents/workspace-record-detail.css";
import "@/components/documents/workspace-document.css";
import { BrandSkeleton } from "../brand-skeleton";
import { PlaybookMenu } from "./playbook-menu";
import "../brand.css";
import { plain } from "@/lib/server/desktop/plain";

export const metadata = { title: "Playbook" };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export default function BrandPlaybookPage(props: Props) {
  return <Suspense fallback={<BrandSkeleton tab="playbook" label="Loading the playbook…" />}><Playbook {...props} /></Suspense>;
}

function Group({ group, tone }: { group: DocumentGroup; tone?: "do" | "dont" }) {
  return <div className="bp-group" data-tone={tone}><h3>{group.title}</h3>{renderDocumentBlocks(group.nodes)}</div>;
}

/** One part under its heading, where the menu and older addresses lead. Each part of the strategy has the way to its editor. */
function Part({ id, title, sub, edit, children }: { id: string; title: string; sub?: string; edit?: boolean; children?: ReactNode }) {
  return (
    <section className="bp-part" id={id} aria-labelledby={id + "-title"} tabIndex={-1}>
      <CardHead id={id + "-title"} title={title} sub={sub}>
        {edit && <EditLink href="/brand/playbook?edit=1" label="Edit the strategy" />}
      </CardHead>
      {children}
    </section>
  );
}

const approvals = { id: "your-ok", title: "What needs your OK" };

async function Playbook({ searchParams }: Props) {
  const [query, { brand, playbook, campaigns, error }] = await Promise.all([searchParams, loadBrandPage()]);
  if (!brand) return <BrandMissing error={error} />;

  if (playbook && query.edit === "1") return (
    <BrandFrame tab="playbook" brand={brand} campaigns={campaigns}>
      <section className="bp-card" aria-labelledby="bp-editing">
        <CardHead id="bp-editing" title="Edit strategy" sub={playbook.name} />
        <div className="record-editor"><WorkspaceRecordEditor collection="playbooks" path="/brand/playbook" record={playbook} /></div>
      </section>
    </BrandFrame>
  );

  const look = brandLook(brand);
  const document = playbook ? parseWorkspaceDocument(inBrandWords(playbook.strategy, look)) : undefined;
  const description = inBrandWords(playbook?.description ?? "", look);
  const sections = document?.sections ?? [];
  // What the strategy says before its first heading is its summary, under the playbook's own name.
  const opening = document ? [...(document.tagline ? [document.tagline] : []), ...document.lede, ...document.intro] : [];
  const summary = playbook && (description || opening.length || !sections.length) ? { id: "summary", title: playbook.name } : undefined;
  const parts = [...summary ? [summary] : [], ...sections.map(({ id, title }) => ({ id, title })), ...campaigns.length ? [approvals] : []];
  const asked = parts.find(({ id }) => id === query.section)?.id;
  const saved = query.saved === "1";

  return (
    <BrandFrame tab="playbook" brand={brand} campaigns={campaigns}>
      {saved && <p className="ds-saved" role="status">Strategy saved.</p>}
      {!playbook ? (
        <section className="bp-card" aria-labelledby="bp-playbook">
          <CardHead id="bp-playbook" title="Playbook" />
          <p className="bp-empty">{plain("No playbook is saved yet. oma-agent writes it after it researches your business.")}</p>
        </section>
      ) : (
        <div className="bp-lib bp-parts">
          <PlaybookMenu parts={parts} asked={asked} />
          <div className="bp-panel">
            {summary && (
              <Part {...summary} sub={description || undefined} edit>
                {opening.length > 0 && <div className="doc-prose bp-lead">{renderDocumentBlocks(opening)}</div>}
                {!opening.length && !sections.length && !description && <p className="bp-empty">No strategy saved yet.</p>}
              </Part>
            )}
            {sections.map(({ id, title, lead, guidance, groups }) => (
              <Part key={id} id={id} title={title} edit>
                {lead.length > 0 && <div className="doc-prose bp-lead">{renderDocumentBlocks(lead)}</div>}
                {guidance && (
                  <div className="bp-two">
                    <Group group={guidance.dos} tone="do" />
                    <Group group={guidance.donts} tone="dont" />
                  </div>
                )}
                {groups.map((group, index) => <Group key={index} group={group} />)}
              </Part>
            ))}
            {campaigns.length > 0 && (
              <Part {...approvals} sub="Each campaign sets its own.">
                <ul className="bp-rules">
                  {campaigns.map((campaign) => {
                    const words = approvalWords(campaign);
                    return (
                      <li key={campaign.id}>
                        <span><b>{campaign.name}</b><small>{words.detail}</small></span>
                        <span className="bp-tag" data-tone={words.tone === "auto" ? "warn" : "good"}>{words.label}</span>
                        <Link className="bp-soft" href={campaignPath(campaign.id, "settings")} aria-label={`Change what ${campaign.name} asks you`}>Change</Link>
                      </li>
                    );
                  })}
                </ul>
              </Part>
            )}
          </div>
        </div>
      )}
    </BrandFrame>
  );
}
