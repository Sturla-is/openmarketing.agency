/** Displays the brand's research: its documents beside a reader, its repositories, competitors and website signals. */

import Link from "next/link";
import { ArrowLeft, ArrowRight, ArrowUpRight, FolderGit2, Radar, Swords } from "lucide-react";
import type { ReactNode } from "react";

import { DesignedDocument } from "@/components/documents/designed-document";
import { ResearchNav } from "@/components/brand/research-nav";
import { brandLook, type BrandLook } from "@/lib/brand/brand-look";
import { assetLabel, documentName } from "@/lib/brand/brand-words";
import { withoutFileNotes } from "@/lib/brand/file-notes";
import type { DocumentLayoutState } from "@/lib/server/documents/document-layout";
import type { SavedBrand, SavedBrandDocument } from "@/lib/server/agent/agent-workspace";

const signalLabels = {
  observed: "Observed", not_checked: "Unchecked", not_detected: "Not detected",
};
/** Found reads as good; anything else is a plain pill, since a missing channel is a fact, not a fault. */
const tones: Record<string, "good" | "plain"> = { verified: "good", observed: "good" };

function publicUrl(value: string) {
  const url = URL.parse(value);
  return url && (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password ? url : undefined;
}

function ExternalLink({ url, label }: { url: string; label?: string }) {
  const parsed = publicUrl(url);
  if (!parsed) return null;
  return <a href={parsed.href} target="_blank" rel="noreferrer">
    {label ?? parsed.hostname}<ArrowUpRight size={13} aria-hidden="true" />
  </a>;
}

/** A white panel of rows, each with its mark, what it is, its links, and a status pill at the far end. */
function SourcePanel({ heading, note, children }: { heading: string; note?: string; children: ReactNode }) {
  return (
    <section className="record-group workspace-sources ds-panel ds-section">
      <div className="ds-section-title"><h2>{heading}</h2>{note && <span className="rec-count">{note}</span>}</div>
      <ul className="rec-rows">{children}</ul>
    </section>
  );
}

function Row({ mark, title, status, tone, children }: {
  mark: ReactNode; title: ReactNode; status?: string; tone?: "good" | "plain"; children?: ReactNode;
}) {
  return (
    <li className="ds-item rec-row">
      <span className="ds-ball" data-size="sm" aria-hidden="true">{mark}</span>
      <div>
        <strong>{title}</strong>
        {children}
      </div>
      {status && <span className="ds-status" data-tone={tone ?? "plain"}>{tone === "good" && <i aria-hidden="true" />}{status}</span>}
    </li>
  );
}

type Props = {
  brand: SavedBrand;
  path: string;
  selected?: { document?: SavedBrandDocument; error?: string };
  layout?: DocumentLayoutState;
  /** The brand's colours and fonts, drawn: they stand above its design guidelines, which only name them. */
  samples?: ReactNode;
};

/** The title the workspace gives the document agents keep the brand's look in. */
const designGuide = "Design guidelines";

function ResearchDocument({ brandId, document, look, layout }: {
  brandId: string; document: SavedBrandDocument; look: BrandLook; layout?: DocumentLayoutState;
}) {
  return <DesignedDocument target={{ kind: "research", id: brandId, documentId: document.id }} {...layout} look={look}
    markdown={document.content} name={documentName(document.title)} empty="This document is empty." />;
}

export function BrandResearch({ brand, path, selected, layout, samples }: Props) {
  // `path` is the Research tab itself, such as /brand/research; each document opens with ?document=.
  const documentHref = (id: string) => path + "?document=" + id + "#brand-document";
  /** A link to the document a file is, where Research shows it. */
  const reference = (file: string, label: string) => {
    const document = brand.documents?.find(({ path }) => path === file.split("#")[0]);
    return document && <Link href={documentHref(document.id)} prefetch={false}>{label}</Link>;
  };
  const source = publicUrl(brand.designSource ?? "")?.href;
  const items = (brand.documents ?? []).map(({ id, title, path: file }) => ({ id, label: documentName(title), file }));
  const index = items.findIndex(({ id }) => id === selected?.document?.id);
  const previous = index > 0 ? items[index - 1] : undefined;
  const next = index >= 0 ? items[index + 1] : undefined;
  return (
    <div className="record-groups" id="brand-research">
      {!items.length && source && <p className="ds-note"><ExternalLink url={source} label="Your design system" /></p>}
      {items.length > 0 && (
        <div className="research-reader">
          <ResearchNav items={source ? [...items, { id: "design-source", label: "Your design system", file: "design/", href: source }] : items}
            selectedId={selected?.document?.id} basePath={path} />
          <section id="brand-document" className="research-document record-structured" aria-labelledby="document-title">
            <header className="research-document-heading">
              <h2 id="document-title">{selected?.document ? documentName(selected.document.title) : "Brand document"}</h2>
              {index >= 0 && items.length > 1 && (
                <nav className="research-pager" aria-label="Document pages">
                  {previous
                    ? <Link href={path + "?document=" + previous.id} scroll={false} prefetch={false} aria-label={"Previous: " + previous.label}><ArrowLeft size={15} aria-hidden="true" /></Link>
                    : <span aria-hidden="true"><ArrowLeft size={15} /></span>}
                  <span>{index + 1} of {items.length}</span>
                  {next
                    ? <Link href={path + "?document=" + next.id} scroll={false} prefetch={false} aria-label={"Next: " + next.label}><ArrowRight size={15} aria-hidden="true" /></Link>
                    : <span aria-hidden="true"><ArrowRight size={15} /></span>}
                </nav>
              )}
            </header>
            {selected?.document?.title === designGuide && samples}
            {selected?.document
              ? <ResearchDocument brandId={brand.id} document={selected.document} look={brandLook(brand)} layout={layout} />
              : <p className="ds-problem" role="alert">{selected?.error ?? "Choose a document to read."}</p>}
          </section>
        </div>
      )}
      {!!brand.repositories?.length && (
        <SourcePanel heading="Repositories">
          {brand.repositories.map(({ label, url, commit, notes }, index) => (
            <Row key={index} mark={<FolderGit2 size={18} strokeWidth={2.2} />} title={assetLabel(label)}
              status={commit ? "Analyzed " + commit.slice(0, 7) : undefined}>
              <span className="rec-links"><ExternalLink url={url} />{notes && reference(notes, "Read repository notes")}</span>
            </Row>
          ))}
        </SourcePanel>
      )}
      {!!brand.competitors?.length && (
        <SourcePanel heading="Competitors">
          {brand.competitors.map(({ id, label, url, sources, report }, index) => (
            <Row key={index} mark={<Swords size={18} strokeWidth={2.2} />} title={<>{label}{id && id !== label && <small>{id}</small>}</>}>
              <span className="rec-links">
                {url && <ExternalLink url={url} />}
                {sources.map((source, i) => <ExternalLink key={i} url={source} label={"Source " + (i + 1)} />)}
                {report && reference(report, "Read competitor report")}
              </span>
            </Row>
          ))}
        </SourcePanel>
      )}
      {!!brand.signals?.length && (
        <SourcePanel heading="Public website signals">
          {brand.signals.map(({ label, status, signal, evidence }) => (
            <Row key={label} mark={<Radar size={18} strokeWidth={2.2} />} title={assetLabel(label)} status={signalLabels[status]} tone={tones[status]}>
              {signal && <p>{withoutFileNotes(signal)}</p>}
              {evidence && <span className="rec-links">{reference(evidence, evidence.includes("#") ? "Read evidence · " + assetLabel(evidence.split("#")[1]) : "Read evidence")}</span>}
            </Row>
          ))}
        </SourcePanel>
      )}
      {!items.length && !source && !brand.repositories?.length && !brand.competitors?.length && !brand.signals?.length && (
        <p className="record-empty ds-note">No brand research saved yet.</p>
      )}
    </div>
  );
}
