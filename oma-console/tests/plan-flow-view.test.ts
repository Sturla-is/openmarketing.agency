/** Checks how the Plan tab draws a campaign's plan flow: the goal, the setup chat's cards, how it starts again, and the fallback. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { flowAgents, planStep } from "../lib/campaigns/campaign-plan";
import { parsePlanFlow, type PlanFlow } from "../lib/campaigns/plan-flow";

const require = createRequire(import.meta.url);
require.extensions[".css"] = () => {};
const { CampaignPlan } = require("../components/campaigns/plan/campaign-plan.tsx") as typeof import("../components/campaigns/plan/campaign-plan");
const { PlanFlowView } = require("../components/campaigns/plan/plan-flow.tsx") as typeof import("../components/campaigns/plan/plan-flow");
const { CampaignToolsContext } = require("../lib/campaigns/use-campaign-tools-state.ts") as typeof import("../lib/campaigns/use-campaign-tools-state");

const example = readFileSync(new URL("../lib/campaigns/plan-flow/example.yaml", import.meta.url), "utf8");
const flow = (parsePlanFlow(example) as { ok: true; flow: PlanFlow }).flow;
const agentIds = ["technical-seo__orchestrator", "technical-seo__technical-auditor", "technical-seo__publisher", "technical-seo__analyst"];
const tools = [
  { id: "google-search-console", name: "Google Search Console", slug: "google_search_console" },
  { id: "github", name: "GitHub", slug: "github" },
  { id: "dataforseo", name: "DataForSEO", slug: "dataforseo" },
];
const plans = Array.from({ length: 14 }, (_, i) => `Plan item ${i + 1} as **written**.`);
const campaign = {
  id: "technical-seo", orchestrator: "technical-seo__orchestrator", description: "Make the site crawlable.",
  goals: ["A long goal paragraph."], plans, requiredIntegrations: tools, flow,
};

function draw(drawn: PlanFlow) {
  return renderToStaticMarkup(createElement(PlanFlowView, {
    campaignId: "technical-seo", items: plans.map((plan) => planStep(plan, agentIds)),
    plan: { flow: drawn, agents: flowAgents(agentIds, "technical-seo__orchestrator"), tools: Object.fromEntries(tools.map((tool) => [tool.id, { name: tool.name, slug: tool.slug }])) },
  }));
}
/** What the page says, without its markup. */
const read = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&nbsp;|\s+/g, " ").replace(/ +/g, " ").trim();

test("names the flow's roles after the campaign's agents, with the coordinator as team lead, each with its mascot", () => {
  const agents = flowAgents(agentIds, "technical-seo__orchestrator");
  // The mascots are dealt as on the Agents tab: the team lead first, as the blob.
  assert.deepEqual(agents["technical-auditor"], { label: "Technical auditor", face: "Technical auditor", mascot: "clover" });
  assert.deepEqual(agents.orchestrator, { label: "Team lead", face: "lead", mascot: "blob" });
  assert.equal(agents["team-lead"], agents.orchestrator);
  assert.deepEqual(agents.publisher, { label: "Publisher", face: "Publisher", mascot: "ball" });
});

test("draws what the campaign does on the setup chat's cards: its goal, each step with who does it and how often, and how it starts again", () => {
  const html = draw(flow);
  // Drawn finished before the run starts, so the page reads without motion.
  assert.match(html, /<section class="pf" data-state="still" aria-labelledby="[^"]+">/);
  assert.match(html, /<h2 id="[^"]+">What it does<\/h2><p>Open a step to see that part of the plan\.<\/p>/);
  assert.match(html, /<div class="pf-goal"><svg[^]*?<\/svg><b>Goal<\/b><p>Searchers reach fast, indexed pages that lead to sign-ups\.<\/p><\/div>/);
  // Each card is a button that opens its part of the plan.
  assert.equal(html.match(/<button type="button" class="plan-graph-step"[^>]*aria-haspopup="dialog"/g)?.length, 6);
  assert.match(read(html), /6 steps · repeats weekly Search Console 1 Reads which pages Google indexes and which ones slipped\. Team lead Weekly Site audit 2 /);
  // An agent wears its character, named on hover; the name beside it is what a screen reader says.
  assert.match(html, /<span class="plan-graph-doer" title="Team lead"><img src="[^"]*\/agents\/blob\.webp" alt=""\/><b>Team lead<\/b><\/span>/);
  assert.match(html, /title="Technical auditor"><img src="[^"]*\/agents\/clover\.webp" alt=""\/>/);
  // Work only a person does, that isn't a decision in Approvals, is a card like any other.
  assert.match(read(html), /Merge and deploy 5 You review, merge and deploy\. The team never does\. Y You Per fix/);
  // A running campaign has no "now" and no setup steps to point at.
  assert.doesNotMatch(read(html), /\bNow\b|step 4/);
  assert.match(html, /<div class="pf-back"><svg[^]*?<\/svg><p>The next week, the team lead goes back to “Search Console”, and it starts again\.<\/p><\/div>/);
  // Nothing is open until a card is chosen, and the cards are the only buttons: the campaign's own Pause is at the top of the page.
  assert.doesNotMatch(html, /role="dialog"/);
  assert.equal(html.match(/<button/g)?.length, 6);
});

test("the work never goes back to set-up: the line under the cards names the one after it, which stays lit", () => {
  const kit = { title: "Site record", text: "Maps every page once.", agent: "technical-auditor", glyph: "crawl" as const, when: "First" };
  const html = draw({ ...flow, steps: [kit, ...flow.steps.slice(0, 4)] });
  assert.match(html, /<p>The next week, the team lead goes back to “Search Console”, and it starts again\.<\/p>/);
  assert.match(html, /<li data-again="true"[^>]*><button[^>]*>(?:(?!<\/li>).)*<b>Search Console<\/b>/);
  assert.equal(html.match(/data-again/g)?.length, 1);
  // A campaign that runs once has no card to come back to.
  const once = draw({ ...flow, loop: undefined });
  assert.doesNotMatch(once, /data-again|starts again/);
  assert.match(once, /<div class="pf-back"><svg[^]*?<\/svg><p>It runs once, and ends with “[^”]+”\.<\/p><\/div>/);
});

test("a card says when its tool isn't connected, and the approval whether it waits for the owner", () => {
  const steps = [flow.steps[0], { title: "You approve", text: "You read each fix first.", agent: "you", glyph: "approve" as const }, flow.steps[5]];
  const show = (mode: "approve" | "yolo", missing: { id: string; name: string }[]) => read(renderToStaticMarkup(createElement(
    CampaignToolsContext.Provider, { value: { missing } as unknown as React.ContextType<typeof CampaignToolsContext> },
    createElement(CampaignPlan, { campaign: { ...campaign, mode, flow: { ...flow, steps } }, agentIds, original: null }),
  )));
  const waiting = show("approve", [{ id: "google-search-console", name: "Google Search Console" }]);
  assert.match(waiting, /Search Console 1 Reads which pages Google indexes and which ones slipped\. Not connected Team lead/);
  assert.match(waiting, /You You approve Waits in Approvals 2 Approve Ask for changes/);
  const alone = show("yolo", []);
  assert.doesNotMatch(alone, /Not connected/);
  assert.match(alone, /You You approve Approved automatically 2 /);
});

test("shows the flow on the Plan tab, and falls back when it doesn't read", () => {
  const html = renderToStaticMarkup(createElement(CampaignPlan, { campaign, agentIds, original: null }));
  assert.match(html, /class="pf"/);
  // The description is already under the page's title.
  assert.doesNotMatch(html, /Make the site crawlable/);
  // The tools list stays.
  assert.match(html, /GitHub<\/li>/);

  // A flow saved in an earlier format, with phases, still draws: one card per phase.
  const short = flow.steps.map((step) => ({ ...step, text: undefined }));
  const old = { goal: { text: flow.goal, measures: ["Pages"] }, scope: "Older format.", phases: [
    { name: "Baseline", when: "Weeks 0-2", steps: short.slice(0, 3) }, { name: "Keep healthy", steps: short.slice(3) },
  ] };
  const older = renderToStaticMarkup(createElement(CampaignPlan, { campaign: { ...campaign, flow: old }, agentIds, original: null }));
  assert.equal(older.match(/class="plan-graph-step"/g)?.length, 2);
  assert.match(read(older), /Baseline 1 Search Console, Site audit and Fix list\./);
  assert.doesNotMatch(older, /Older format/);

  const broken = renderToStaticMarkup(createElement(CampaignPlan, {
    campaign: { ...campaign, flow: { steps: "not a list" } }, agentIds, original: null,
  }));
  assert.doesNotMatch(broken, /class="pf"/);
  // Without a flow there is nothing to say under "What it does", and the whole plan still shows.
  assert.doesNotMatch(broken, /What it does|Make the site crawlable/);
  assert.match(broken, /The plan in full/);
  assert.equal(broken.match(/class="pp-card"/g)?.length, 14);
});
