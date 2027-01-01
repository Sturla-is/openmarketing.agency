"use client";

/** Shows every research document at once, one row per folder above the open document, so the document keeps the full width. */

import Link from "next/link";
import { useState } from "react";
import { ArrowUpRight } from "lucide-react";

import { SearchField } from "@/components/shared/search-field";
import { assetLabel } from "@/lib/brand/brand-words";

/** `href`: a page elsewhere, such as the brand's own design system, which opens beside the Console. */
export type ResearchNavItem = { id: string; label: string; file: string; href?: string };

/** Folders by what agents keep in them: what the brand's website says, and what the brand itself posted and advertised. */
const folderNames: Record<string, string> = { "docs/public": "Your website", "research/own": "Your posts and ads" };

/** Turn a folder path such as `docs/repository/clozva-website` into a readable name like "Clozva website". */
export function folderLabel(folder: string) {
  return folderNames[folder] ?? assetLabel(folder.split("/").at(-1) || "documents");
}

/** Group documents by their folder, keeping the order the agent saved them in. */
export function groupDocuments(items: ResearchNavItem[]) {
  const groups = new Map<string, ResearchNavItem[]>();
  for (const item of items) {
    const folder = item.file.includes("/") ? item.file.slice(0, item.file.lastIndexOf("/")) : "";
    groups.set(folder, [...groups.get(folder) ?? [], item]);
  }
  return [...groups].map(([folder, documents]) => ({ folder, documents }));
}

export function ResearchNav({ items, selectedId, basePath }: { items: ResearchNavItem[]; selectedId?: string; basePath: string }) {
  const [query, setQuery] = useState("");
  const search = query.trim().toLowerCase();
  const groups = groupDocuments(items.filter(({ label, file }) =>
    (label + " " + folderLabel(file.slice(0, Math.max(0, file.lastIndexOf("/"))))).toLowerCase().includes(search)));

  return (
    <nav className="research-index" aria-label="Research documents">
      <div className="research-index-heading">
        <h2>Documents <span>{items.length}</span></h2>
        {items.length > 12 && <SearchField label="Filter documents" value={query} onChange={(event) => setQuery(event.target.value)}
          placeholder="Filter documents" />}
      </div>
      <dl>
        {groups.map(({ folder, documents }) => (
          <div key={folder || "root"}>
            <dt>{folderLabel(folder)}</dt>
            <dd>
              {documents.map(({ id, label, href }) => href
                ? <a key={id} href={href} target="_blank" rel="noreferrer">{label} <ArrowUpRight size={13} aria-hidden="true" /></a>
                : <Link key={id} href={basePath + (basePath.includes("?") ? "&" : "?") + "document=" + id} scroll={false} prefetch={false}
                  aria-current={id === selectedId ? "page" : undefined}>{label}</Link>)}
            </dd>
          </div>
        ))}
      </dl>
      {!groups.length && <p className="research-index-empty">No documents match “{query.trim()}”.</p>}
    </nav>
  );
}
