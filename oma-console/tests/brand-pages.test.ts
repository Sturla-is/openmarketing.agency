/** Verifies the rail's Brand item and the Brand pages: what they read from the saved brand, and what they show. */

import assert from "node:assert/strict";
import Module, { createRequire } from "node:module";
import { test, type TestContext } from "node:test";
import { createElement, type ComponentType } from "react";
import { renderToReadableStream } from "react-dom/server";

import { approvalWords, brandAudience, brandDifference, brandIcon, brandLinks, brandRecords } from "../lib/brand/brand-profile";
import { followingCampaigns } from "../lib/brand/brand-words";
import { railDestinationOf } from "../lib/shared/console-rail";
import type { AgentWorkspace, SavedBrand, SavedCampaign } from "../lib/server/agent/agent-workspace";

const knowledge = `# Fernway brand knowledge

## Snapshot
- Coffee subscriptions for home brewers.

## Positioning & Messaging
- **Roasted to order**: beans ship within 48 hours of roasting.
- Pause or skip any month.
Sources: https://fernway.example/about

## Audience
- **Home brewers** — people who grind at home and want fresher beans.
- **Offices:** teams that want a weekly delivery.
Sources: https://fernway.example

## Open Questions
- Do they sell gift cards?
`;

const brand = {
  id: "fernway", name: "Fernway", description: "Coffee for home brewers.", revision: "a".repeat(64),
  knowledge, knowledgeRevision: "b".repeat(64), logos: {}, assets: {},
  palette: { fern: "#2F5D50", cream: "#F4EBDD", bad: "green" },
  assetFiles: [
    { id: "c".repeat(32), category: "logos", mediaType: "image/svg+xml", label: "fernway-mark", file: "logos/mark.svg", sourceUrl: "" },
    { id: "9".repeat(32), category: "logos", mediaType: "image/png", label: "mark-white", file: "logos/mark-white.png", sourceUrl: "" },
    { id: "f".repeat(32), category: "screenshots", mediaType: "image/png", label: "", file: "screens/about-desktop.png", sourceUrl: "" },
  ],
  channels: [
    { label: "Website", status: "verified", url: "https://www.fernway.example/" },
    { label: "Blog", status: "not_found", url: "https://fernway.example/blog" },
    { label: "linkedin", status: "verified", url: "https://www.linkedin.com/company/fernway" },
    { label: "x", status: "verified", url: "javascript:alert(1)" },
    { label: "instagram", status: "verified", url: "https://www.linkedin.com/company/fernway" },
  ],
  repositories: [{ label: "fernway/site", url: "https://github.com/fernway/site" }],
  competitors: [{ label: "Bean Box", url: "https://beanbox.example", sources: [] }],
} as unknown as SavedBrand;

const campaign = (id: string, name: string, extra: object) =>
  ({ id, name, description: "", playbookId: "fernway-plan", installationState: "installed", ...extra }) as unknown as SavedCampaign;
const campaigns = [
  campaign("launch", "Spring launch", { lifecycleState: "resumed", configuration: { mode: "approve", replies: "auto" } }),
  campaign("quiet", "Quiet weeks", { lifecycleState: "paused", mode: "yolo" }),
];
const playbook = {
  id: "fernway-plan", name: "Fernway strategy", description: "", brandId: "fernway", revision: "d".repeat(64),
  strategy: "Lead with freshness.\n\n## Messaging\n\nSay roasted to order.\n\n### Do\n- Name the roast date.\n\n### Don't\n- Say artisanal.\n\n## Priorities\n\n### Win back lapsed buyers\nOffer a free month.\n",
};
const workspace = { brands: [brand], playbooks: [playbook], campaigns } as unknown as AgentWorkspace;

test("the rail puts the brand and the playbook under Brand, and an asset the agents made under Campaigns", () => {
  const at = (path: string) => railDestinationOf(path)?.label;
  assert.equal(at("/brand"), "Brand");
  assert.equal(at("/brand/playbook"), "Brand");
  assert.equal(at("/brand/assets"), "Brand");
  assert.equal(at("/workspace/brands/fernway"), "Brand");
  assert.equal(at("/workspace/playbooks/fernway-plan"), "Brand");
  assert.equal(at("/previews"), undefined, "Assets is no longer on the rail");
  assert.equal(at("/previews/launch/hero"), "Campaigns");
  assert.equal(at("/workspace/agents/writer"), "Campaigns");
  assert.equal(at("/campaigns/launch"), "Campaigns");
  assert.equal(at("/campaigns"), "Campaigns");
  assert.equal(at("/connections/messaging"), "Connections");
  assert.equal(at("/settings/agents"), "Settings");
  assert.equal(at("/connections/ai-clients"), "Connections");
  assert.equal(at("/server/hosting"), "Server");
  assert.equal(at("/server/incidents"), "Server");
  assert.equal(at("/connections/apps"), "Connections");
  assert.equal(at("/connections/external-mcp"), "Connections");
  assert.equal(at("/server/updates"), "Server");
  assert.equal(at("/settings/privacy"), "Settings");
  assert.equal(at("/brandnew"), undefined);
});

test("the brand pages read who it is for, what sets it apart, and where people find it", () => {
  assert.deepEqual(brandRecords(workspace).campaigns.map(({ id }) => id), ["launch", "quiet"]);
  assert.equal(followingCampaigns(1), "your campaign");
  assert.equal(followingCampaigns(7), "all 7 campaigns");

  const plain = (points: ReturnType<typeof brandAudience>) => points.map(({ lead, text }) =>
    [lead, text.map((node) => ("value" in node ? node.value : "")).join("")]);
  assert.deepEqual(plain(brandAudience(brand)), [
    ["Home brewers", "people who grind at home and want fresher beans."],
    ["Offices", "teams that want a weekly delivery."],
  ]);
  assert.deepEqual(plain(brandDifference(brand)), [
    ["Roasted to order", "beans ship within 48 hours of roasting."],
    [undefined, "Pause or skip any month."],
  ]);
  assert.deepEqual(brandAudience({ ...brand, knowledge: "## Snapshot\n- Coffee." }), []);
  assert.deepEqual(plain(brandAudience({ ...brand, knowledge: "## Audience\n- Roasters\n- Sources: https://fernway.example" })), [[undefined, "Roasters"]]);

  // Only verified, safe addresses, each once; a repository reads as its host.
  assert.deepEqual(brandLinks(brand), [
    { label: "Website", href: "https://www.fernway.example/", detail: "fernway.example" },
    { label: "LinkedIn", href: "https://www.linkedin.com/company/fernway", detail: "linkedin.com/company/fernway" },
    { label: "GitHub", href: "https://github.com/fernway/site", detail: "github.com/fernway/site" },
  ]);
});

test("the brand's tile shows the company's icon: its app icon first, then other icons, its favicon, a logo mark", () => {
  const file = (id: string, category: string, path: string, mediaType: string, label = "") =>
    ({ id: id.repeat(32), category, file: path, label, mediaType, sourceUrl: "" });
  const withFiles = (assetFiles: object[], logos: Record<string, string> = {}) => ({ ...brand, assetFiles, logos }) as unknown as SavedBrand;
  const icons = [
    file("1", "icons", "icons/favicon.ico", "application/octet-stream"),
    file("2", "icons", "icons/favicon-192.png", "image/png"),
    file("3", "icons", "icons/icon-1.svg", "image/svg+xml"),
    file("4", "icons", "icons/app-icon.png", "image/png"),
  ];
  const marks = [
    file("5", "logos", "logos/white.png", "image/png", "mark-white"),
    file("6", "logos", "logos/wordmark.png", "image/png", "wordmark"),
    file("7", "logos", "logos/with-bg.png", "image/png", "mark-on-tile"),
  ];
  const at = (id: string) => `/api/workspace/brands/fernway/assets/${id.repeat(32)}`;
  assert.equal(brandIcon(withFiles([...marks, ...icons])), at("4"));
  assert.equal(brandIcon(withFiles([...marks, ...icons.slice(0, 3)])), at("3"));
  assert.equal(brandIcon(withFiles([...marks, ...icons.slice(0, 2)])), at("2"));
  assert.equal(brandIcon(withFiles([...marks, icons[0]])), at("7"), "a favicon.ico can't be shown, so a mark logo is next");
  assert.equal(brandIcon(withFiles(marks.slice(0, 2))), undefined, "a white mark or a wordmark is not an icon");
  assert.equal(brandIcon(withFiles([file("8", "icons", "icons/lucide-sprite.svg", "image/svg+xml"), marks[2]])), at("7"),
    "an icon set's sprite sheet draws nothing, so a mark logo is next");
  assert.equal(brandIcon(withFiles([file("8", "icons", "icons/icons.svg", "image/svg+xml"), marks[2]])), at("7"), "and so is a set saved as icons.svg");
  assert.equal(brandIcon(withFiles([], { mark: "logos/mark.png" })), "/api/workspace/brands/fernway/logos/mark");
  assert.equal(brandIcon(withFiles([], { mark: "logos/mark.svg", horizontal: "logos/wide.png" })), undefined);
});

test("what needs the owner's OK reads each campaign's own setting", () => {
  assert.equal(approvalWords(campaigns[0]).detail, "Posts wait for you. Replies go out on their own.");
  assert.equal(approvalWords(campaigns[1]).label, "Sends on its own");
  assert.equal(approvalWords(campaign("plain", "Plain", {})).detail, "Every post and reply waits for you.");
  assert.equal(approvalWords(campaign("held", "Held", { configuration: { mode: "control" } })).label, "Only what you approve");
});

function stub(t: TestContext, file: string, exports: object) {
  const require = createRequire(import.meta.url);
  const previous = require.cache[file];
  const replacement = new Module(file);
  replacement.exports = exports;
  replacement.loaded = true;
  require.cache[file] = replacement;
  t.after(() => { if (previous) require.cache[file] = previous; else delete require.cache[file]; });
}

/** Renders a Brand route as the server would, with the workspace, the session and server actions stubbed. */
async function renderBrandRoute(t: TestContext, route: string, records: AgentWorkspace | undefined, path: string, query: Record<string, string> = {}) {
  const require = createRequire(import.meta.url);
  const workspaceModule = require.resolve("../lib/server/agent/agent-workspace");
  stub(t, require.resolve("../lib/auth/dal"), { requireUser: async () => ({ id: "owner" }) });
  stub(t, require.resolve("../app/actions/chat"), { sendChatMessage: async () => ({ ok: true }) });
  stub(t, require.resolve("../app/actions/workspace"), { saveWorkspaceEdit: async () => ({ message: "" }) });
  stub(t, require.resolve("next/navigation"), { usePathname: () => path, useRouter: () => ({ refresh() {} }) });
  stub(t, workspaceModule, { ...require(workspaceModule), loadAgentWorkspace: async () => (records ? { records } : { error: "oma-agent is offline." }) });
  stub(t, require.resolve("../lib/server/agent/uploads"), {
    listUploads: async () => [{ id: "e".repeat(32), name: "press-kit.png", size: 2048, type: "image/png", createdAt: "2026-12-01T00:00:00Z" }],
  });
  stub(t, require.resolve("../lib/server/documents/document-layout"), {
    readDocumentLayout: () => ({ contentHash: "a".repeat(64), generating: false }),
  });
  // Node renders the real route and its components; Next handles these CSS imports in the app.
  const css = require.extensions[".css"];
  require.extensions[".css"] = () => {};
  t.after(() => { if (css) require.extensions[".css"] = css; else delete require.extensions[".css"]; });
  // Each route loads fresh, so it reads this test's stubs, and the read its page shares with the layout does too.
  const brandFolder = require.resolve("../app/(console)/(workspace)/brand/brand-page").replace(/brand-page\.tsx$/, "");
  const pageWorkspace = require.resolve("../lib/server/agent/page-workspace");
  for (const file of Object.keys(require.cache)) if (file.startsWith(brandFolder) || file === pageWorkspace) delete require.cache[file];
  const page = require.resolve(route);
  const { default: Page } = require(page) as { default: ComponentType<{ searchParams: Promise<Record<string, string>> }> };
  const stream = await renderToReadableStream(createElement(Page, { searchParams: Promise.resolve(query) }));
  await stream.allReady;
  return new Response(stream).text();
}

const text = (html: string) => html.replace(/<!-- -->/g, "").replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, "&");

/** The five tabs as a page draws them: label and address, and which one is open. */
const tabsOf = (html: string) => [...(html.match(/<nav class="bp-tabs" aria-label="Brand">(.*?)<\/nav>/s)?.[1] ?? "")
  .matchAll(/<a([^>]*)>([^<]+)<\/a>/g)].map(([, attributes, label]) =>
  [label, /href="([^"]+)"/.exec(attributes)?.[1], attributes.includes(`aria-current="page"`)]);

test("Brand · Overview shows the brand, how it stands, who it is for, how it looks, its links, who uses it and its knowledge", async (t) => {
  const html = text(await renderBrandRoute(t, "../app/(console)/(workspace)/brand/page", workspace, "/brand"));
  assert.match(html, /<h1><svg[^>]*>.*?<\/svg>Fernway<\/h1>/s);
  assert.match(html, /href="https:\/\/www\.fernway\.example\/"[^>]*>fernway\.example<\/a> · the brand behind all 2 campaigns/);
  assert.match(html, /<a class="bp-primary" href="\/brand\?edit=1">Edit brand<\/a>/);
  assert.deepEqual(tabsOf(html), [
    ["Overview", "/brand", true], ["Links", "/brand/channels", false], ["Research", "/brand/research", false],
    ["Playbook", "/brand/playbook", false], ["Assets", "/brand/assets", false],
  ]);
  assert.ok(html.includes("Coffee for home brewers."));
  // Four verified channels, one of two campaigns running.
  assert.match(html, /<b>4 verified<\/b><em>We couldn’t find your blog<\/em>/);
  assert.match(html, /<b>2 use it<\/b><em>1 running<\/em>/);
  assert.match(html, /<b>Home brewers<\/b>/);
  assert.ok(html.includes("<strong>Roasted to order: </strong>"));
  assert.ok(html.includes(`href="/brand?edit=knowledge"`), "the knowledge cards edit the knowledge file");
  assert.match(html, /<b>Fern<\/b><small>#2F5D50<\/small>/);
  assert.ok(!html.includes(">Bad<"), "only real colours");
  assert.ok(html.includes("linkedin.com/company/fernway") && !html.includes("fernway.example/blog"));
  assert.ok(html.includes(">Bean Box</a>"));
  assert.match(html, /<span>Spring launch<\/span><em>Running<\/em>/);
  assert.match(html, /<span>Quiet weeks<\/span><em>Paused<\/em>/);
  assert.match(html, /id="brand-knowledge"/);
  assert.ok(html.includes("Brand knowledge") && html.includes("Do they sell gift cards?"), "the full brand knowledge is on the page");
  assert.doesNotMatch(html, /\/workspace\/(?:brands|playbooks)\//, "nothing links to the old record pages");
});

test("Brand · Overview leaves out an agent's note about a file, and links the research it named", async (t) => {
  const noted = { ...brand, description: "Coffee for home brewers (see knowledge-base.md).",
    documents: [{ id: "1".repeat(16), title: "channels", path: "research/channels.md" }],
    knowledge: "# Fernway\n\n## Audience\n- Home brewers grind at home (see `research/channels.md`). They order weekly (or more).\n- Offices (see design/DESIGN.md)\n",
  } as unknown as SavedBrand;
  const html = text(await renderBrandRoute(t, "../app/(console)/(workspace)/brand/page", { ...workspace, brands: [noted] }, "/brand"));
  const wells = html.match(/<ul class="bp-wells">(.*?)<\/ul>/s)?.[1] ?? "";
  assert.ok(wells.includes(`Home brewers grind at home. They order weekly (or more). <a class="bp-see" href="/brand/research?document=${"1".repeat(16)}">See the research</a>`));
  assert.match(wells, /<span>Offices<\/span>/, "a file Research doesn't show leaves nothing behind");
  assert.ok(html.includes("<p>Coffee for home brewers.</p>"));
  assert.doesNotMatch(html, /channels\.md|DESIGN\.md|knowledge-base\.md/, "the brand knowledge leaves them out too");
  // The editor still holds what is saved, notes and all.
  const editor = text(await renderBrandRoute(t, "../app/(console)/(workspace)/brand/page", { ...workspace, brands: [noted] }, "/brand", { edit: "knowledge" }));
  assert.ok(editor.includes("(see `research/channels.md`)"));
});

test("Brand · Overview opens the brand's editors in place", async (t) => {
  const brandForm = text(await renderBrandRoute(t, "../app/(console)/(workspace)/brand/page", workspace, "/brand", { edit: "1" }));
  assert.match(brandForm, /<h2 id="bp-editing">Edit brand<\/h2>/);
  assert.ok(brandForm.includes(`name="name"`) && brandForm.includes(`href="/brand"`), "the form and its Cancel back to the brand");
  const knowledgeForm = text(await renderBrandRoute(t, "../app/(console)/(workspace)/brand/page", workspace, "/brand", { edit: "knowledge" }));
  assert.match(knowledgeForm, /<h2 id="bp-editing">Edit brand knowledge<\/h2>/);
  assert.ok(knowledgeForm.includes(`name="knowledge_base"`));
  const saved = text(await renderBrandRoute(t, "../app/(console)/(workspace)/brand/page", workspace, "/brand", { saved: "knowledge" }));
  assert.ok(saved.includes("Brand knowledge saved."));
});

test("Brand · Links shows the verified pages, the ones to confirm, and the ones not found, as Overview words them", async (t) => {
  const page = (label: string, status: string, url = "") => ({ label, status, url, feedUrl: "", signupUrl: "" });
  const both = async (channels: object[], launches: object[] = []) => {
    const records = { ...workspace, brands: [{ ...brand, channels, launches } as unknown as SavedBrand] };
    return [text(await renderBrandRoute(t, "../app/(console)/(workspace)/brand/channels/page", records, "/brand/channels")),
      text(await renderBrandRoute(t, "../app/(console)/(workspace)/brand/page", records, "/brand"))];
  };
  const saved = brand.channels ?? [];
  const [html, overview] = await both([...saved, page("threads", "not_checked"), page("WhatsApp", "not_checked", "https://wa.me/15550100")],
    [page("producthunt", "not_found")]);
  assert.equal(tabsOf(html).find(([, , open]) => open)?.[0], "Links");
  assert.match(html, /<b>Website<\/b><small>fernway\.example<\/small><\/div><span class="bp-tag" data-tone="good">Verified<\/span>/);
  assert.match(html, /<b>LinkedIn<\/b><small>linkedin\.com\/company\/fernway<\/small>/);
  assert.match(html, /Is this yours\?.*<b>WhatsApp<\/b><small>wa\.me\/15550100<\/small>.*Not confirmed/s);
  assert.match(overview, /<em>1 not confirmed<\/em>/);
  // Research looked for the others, so a page it couldn't get into is as missing as one that isn't there.
  assert.match(html, /We couldn’t find 2 pages<\/h2>.*Add its address\..*<span>Blog<\/span>.*<span>Threads<\/span>/s);
  assert.match(html, /Launch and selling sites<\/h2>.*found none\..*1 of 1.*<span>Product Hunt<\/span>/s);
  assert.doesNotMatch(html + overview, /Not checked yet|Unchecked|haven’t looked/);
  assert.doesNotMatch(html, /javascript:/, "an unsafe address is never a link");
  for (const shown of await both([...saved.filter(({ status }) => status === "verified"), page("threads", "not_found")])) {
    assert.ok(shown.includes("We couldn’t find your Threads page<"), "the same words on both pages");
  }
  for (const shown of await both([page("Website", "verified", "https://fernway.example"), page("Blog", "not_checked"), page("x", "not_checked")])) {
    assert.ok(shown.includes("We haven’t looked for 2 pages yet<"), "nobody has looked yet");
  }
});

test("Brand · Research lists what OMA read about the brand", async (t) => {
  const html = text(await renderBrandRoute(t, "../app/(console)/(workspace)/brand/research/page", workspace, "/brand/research"));
  assert.equal(tabsOf(html).find(([, , open]) => open)?.[0], "Research");
  assert.match(html, /<h2>Repositories<\/h2>.*Fernway\/site/s);
  assert.match(html, /<h2>Competitors<\/h2>.*Bean Box/s);
});

test("Brand · Playbook shows the whole strategy on one page, then what each campaign asks first", async (t) => {
  const route = "../app/(console)/(workspace)/brand/playbook/page";
  const html = text(await renderBrandRoute(t, route, workspace, "/brand/playbook"));
  const menuOf = (page: string) => [...(page.match(/<nav class="bp-menu bp-parts-menu" aria-label="Parts of the playbook">(.*?)<\/nav>/s)?.[1] ?? "")
    .matchAll(/<a([^>]*)>([^<]+)<\/a>/g)].map(([, attributes, label]) => [label, /href="([^"]+)"/.exec(attributes)?.[1], attributes.includes("aria-current")]);
  assert.deepEqual(menuOf(html), [
    ["Fernway strategy", "#summary", true], ["Messaging", "#doc-messaging", false],
    ["Priorities", "#doc-priorities", false], ["What needs your OK", "#your-ok", false],
  ]);
  const parts = [...html.matchAll(/<section class="bp-part" id="([^"]+)" aria-labelledby="([^"]+)"[^>]*>.*?<h2 id="([^"]+)">([^<]+)<\/h2>/gs)];
  assert.deepEqual(parts.map(([, id, , , title]) => [id, title]), [
    ["summary", "Fernway strategy"], ["doc-messaging", "Messaging"], ["doc-priorities", "Priorities"], ["your-ok", "What needs your OK"],
  ], "every part the menu names is on the page, in order");
  assert.ok(parts.every(([, , labelled, heading]) => labelled === heading), "and is named by its heading");
  assert.ok(html.includes("Lead with freshness."), "the text before the first heading opens the playbook");
  assert.match(html, /<div class="bp-group" data-tone="do"><h3>Do<\/h3>/);
  assert.match(html, /<div class="bp-group" data-tone="dont"><h3>Don't<\/h3>/);
  assert.match(html, /<h3>Win back lapsed buyers<\/h3>/);
  assert.equal(html.match(/href="\/brand\/playbook\?edit=1"/g)?.length, 3, "the strategy can be edited from each of its parts");
  assert.match(html, /Spring launch<\/b><small>Posts wait for you\. Replies go out on their own\.<\/small>/);
  assert.match(html, /data-tone="warn">Sends on its own<\/span>/);
  assert.ok(html.includes(`href="/campaigns/quiet?view=settings"`) || html.includes(`href="/campaigns/quiet/settings"`));
  // An older address of one part opens the same page there; one that is gone opens it at the top.
  const opensAt = async (section: string) => menuOf(text(await renderBrandRoute(t, route, workspace, "/brand/playbook", { section }))).find(([, , open]) => open)?.[0];
  assert.equal(await opensAt("doc-priorities"), "Priorities");
  assert.equal(await opensAt("doc-gone"), "Fernway strategy");
  const noted = { ...playbook, strategy: "## Look\n\nPale pages (design/DESIGN.md, design/assets.md) and big type (bold).\n" };
  const look = text(await renderBrandRoute(t, route, { ...workspace, playbooks: [noted] } as unknown as AgentWorkspace, "/brand/playbook"));
  assert.ok(look.includes("Pale pages and big type (bold)."), "an agent's note about a file is left out");
  const editing = text(await renderBrandRoute(t, route, workspace, "/brand/playbook", { edit: "1" }));
  assert.ok(editing.includes(`name="strategy"`) && editing.includes(`href="/brand/playbook"`));
});

test("Brand · Assets shows the colours, the saved files and the owner's uploads, each with a download", async (t) => {
  const html = text(await renderBrandRoute(t, "../app/(console)/(workspace)/brand/assets/page", workspace, "/brand/assets"));
  const kinds = [...(html.match(/<div class="bp-menu"[^>]*>(.*?)<\/div><\/div>/s)?.[1] ?? "").matchAll(/>([^<]+)<\/button>/g)].map(([, label]) => label);
  assert.deepEqual(kinds, ["All (6)", "Colours (2)", "Logos (2)", "Images (1)", "Your files (1)"]);
  assert.ok(html.includes("<b>Fern</b><small>#2F5D50</small>") && !html.includes("green"), "only real colours");
  assert.ok(html.includes(`aria-label="Download Fernway mark"`));
  // An SVG of icons draws nothing by itself, so an SVG's picture is asked for as a preview; what is saved is the file.
  const mark = `/api/workspace/brands/fernway/assets/${"c".repeat(32)}`;
  assert.ok(html.includes(`href="${mark}?preview=1"`) && html.includes(`href="${mark}?download=1"`));
  const card = (name: string) => html.match(new RegExp(`<li class="bp-as"><div class="bp-pv"([^>]*)>(?:(?!</li>).)*<b title="${name}">`, "s"))?.[1];
  assert.equal(card("Fernway mark"), "", "a logo fits inside its preview");
  assert.equal(card("Mark white"), ` data-dark="true"`, "a white logo gets a dark preview");
  assert.equal(card("About desktop"), ` data-fit="top"`, "a page screenshot fills its preview from the top");
  assert.ok(html.includes(`href="/api/uploads/${"e".repeat(32)}?download=1"`));
  assert.match(html, /<small>Your file · PNG · 2(\.0)? KB<\/small>/);
  assert.doesNotMatch(html, /Made by your agents|href="\/previews"/, "what the agents made is on each campaign's Assets tab");
});

test("the Brand pages say why there is no brand yet, or why the workspace couldn't be read", async (t) => {
  const empty = text(await renderBrandRoute(t, "../app/(console)/(workspace)/brand/page", { brands: [], playbooks: [], campaigns: [] } as unknown as AgentWorkspace, "/brand"));
  assert.ok(empty.includes("No brand is saved yet."));
  const offline = text(await renderBrandRoute(t, "../app/(console)/(workspace)/brand/playbook/page", undefined, "/brand/playbook"));
  assert.match(offline, /role="alert">oma-agent is offline\.</);
});
