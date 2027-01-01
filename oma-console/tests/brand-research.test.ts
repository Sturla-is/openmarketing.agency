/** Verifies that brand research opens a designed document beside the grouped file list and page controls. */

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { folderLabel, groupDocuments } from "../components/brand/research-nav";

const documents = [
  { id: "a".repeat(16), title: "market", path: "research/market.md" },
  { id: "b".repeat(16), title: "competitors", path: "research/competitors.md" },
  { id: "c".repeat(16), title: "DESIGN", path: "design/DESIGN.md" },
];

test("groups research documents by folder in saved order", () => {
  const groups = groupDocuments(documents.map(({ id, title, path }) => ({ id, label: title, file: path })).concat({ id: "d", label: "notes", file: "notes.md" }));
  assert.deepEqual(groups.map(({ folder, documents }) => [folder, documents.length]), [["research", 2], ["design", 1], ["", 1]]);
  assert.equal(folderLabel("docs/repository/clozva-website"), "Clozva website");
  assert.equal(folderLabel("research/competitors"), "Competitors");
  assert.equal(folderLabel(""), "Documents");
  assert.equal(folderLabel("docs/public"), "Your website", "what the brand's own pages say");
  assert.equal(folderLabel("research/own"), "Your posts and ads");
});

test("shows the open document beside the list with previous and next links", (t) => {
  const require = createRequire(import.meta.url);
  const sourcesPath = require.resolve("../components/brand/brand-sources.tsx");
  t.after(() => { delete require.cache[sourcesPath]; });
  const { BrandResearch } = require(sourcesPath) as typeof import("../components/brand/brand-sources");
  const brand = { id: "clozva", name: "CLOZVA", description: "", revision: "", knowledge: "", palette: {}, logos: {}, assets: {}, documents };
  const selected = { document: { ...documents[1], content: "# Competitors\n\nCrocs and Joybees." } };
  const layout = { contentHash: "a".repeat(64), generating: false, layout: {
    generatedAt: 1, source: 'root = Stack([TextContent("Crocs and Joybees.")])',
  } };
  const samples = createElement("p", null, "Colours and fonts");
  const page = (props: object) => renderToStaticMarkup(createElement(BrandResearch, { brand, path: "/brand/research", selected, layout, samples, ...props }));
  const html = page({});
  // Every document stays visible above the open one, grouped under readable folder names.
  assert.match(html, /<nav class="research-index" aria-label="Research documents">/);
  assert.match(html, /<dt>Research<\/dt>.*<dt>Design<\/dt>/s);
  assert.match(html, /aria-current="page" href="[^"]+">Competitors<\/a>/);
  assert.equal(html.match(/<a [^>]*href="\/brand\/research\?document=/g)?.length, 5);
  assert.match(html, /<span>2 of 3<\/span>/);
  assert.match(html, /aria-label="Previous: Market"/);
  assert.match(html, /aria-label="Next: DESIGN"/);
  assert.match(html, /Crocs and Joybees\./);
  assert.doesNotMatch(html, /All documents/);
  assert.doesNotMatch(html, /research\/competitors\.md/, "a file's path says nothing to a person");
  // The design guidelines name the brand's colours and fonts, so those stand above them, drawn.
  assert.doesNotMatch(html, /Colours and fonts/);
  const guide = { document: { ...documents[2], title: "Design guidelines", content: "Crocs and Joybees." } };
  // What the workspace calls "Internal documentation" is the brand's help pages in short; a design system elsewhere opens there.
  const index = { id: "d".repeat(16), title: "Internal documentation", path: "docs/public/index.md" };
  const more = page({ brand: { ...brand, documents: [...documents, index], designSource: "https://fernway.example/brand",
    internalDocumentation: { index: index.path, mode: "summarized" } } });
  assert.match(more, /<dt>Design<\/dt><dd><a [^>]+>DESIGN<\/a><a href="https:\/\/fernway\.example\/brand" target="_blank" rel="noreferrer">Your design system /);
  assert.match(more, /<dt>Your website<\/dt><dd><a [^>]+>All help pages<\/a>/);
  assert.match(more, /<span>2 of 4<\/span>/, "only what opens here is counted");
  assert.doesNotMatch(more, /Internal documentation|Summarized|Read index/);
  assert.match(page({ selected: guide }), /Colours and fonts.*Crocs and Joybees\./s);
});
