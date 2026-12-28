/** Checks the plan flow library: reading JSON/YAML, and timing the run of a laid-out plan. Its layout is in plan-graph.test.ts. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { layoutPlanGraph, LONGEST_RUN, parsePlanFlow, planTimeline, readSavedPlanFlow, type PlanFlow } from "../lib/campaigns/plan-flow";

const example = readFileSync(new URL("../lib/campaigns/plan-flow/example.yaml", import.meta.url), "utf8");

function flow(): PlanFlow {
  const result = parsePlanFlow(example);
  assert.ok(result.ok, result.ok ? "" : result.errors.join("; "));
  return result.flow;
}

test("reads the same flow from YAML, JSON, an object or a campaign config that carries it", () => {
  const read = flow();
  assert.equal(read.steps.length, 6);
  assert.deepEqual(read.steps[0], {
    title: "Search Console", text: "Reads which pages Google indexes and which ones slipped.", agent: "orchestrator",
    tool: "google-search-console", when: "Weekly", handoff: "Index data", from: [4],
  });
  assert.equal(read.loop, "Next week");
  assert.deepEqual(parsePlanFlow(JSON.stringify(read)), { ok: true, flow: read });
  assert.deepEqual(parsePlanFlow(read), { ok: true, flow: read });
  assert.deepEqual(parsePlanFlow({ id: "technical-seo", plans: ["…"], flow: read }), { ok: true, flow: read });
  // A step going out on several channels names them all; their logos share its tile.
  const channels = { ...read, steps: [{ ...read.steps[0], tool: ["linkedin", "youtube", "instagram", "x"] }] };
  assert.ok(parsePlanFlow(channels).ok);
  // Dates and other YAML-only types stay text.
  const dated = parsePlanFlow(example.replace("when: Weeks 0–2", "when: 2026-12-10"));
  assert.ok(dated.ok && dated.flow.steps[1].when === "2026-12-10");
});

test("refuses a card that would not read at a glance, saying where", () => {
  const long = parsePlanFlow(example.replace("text: Checks speed, crawling, markup and canonicals on key pages.",
    "text: Checks speed, crawling, markup and canonicals on every key page of the site, then writes it all up."));
  assert.deepEqual(long, { ok: false, errors: ["steps.1.text: Too big: expected string to have <=72 characters"] });
  const bare = structuredClone(flow());
  delete bare.steps[0].tool;
  assert.deepEqual(parsePlanFlow(bare), { ok: false, errors: ["steps.0.glyph: Give the step a tool or a glyph"] });
  const unsaid = structuredClone(flow()) as unknown as { steps: Record<string, unknown>[] };
  delete unsaid.steps[0].text;
  assert.equal(parsePlanFlow(unsaid).ok, false, "every card says what it does");
  assert.equal(parsePlanFlow({ ...flow(), steps: [{ ...flow().steps[0], tool: ["a", "b", "c", "d", "e"] }] }).ok, false);
  assert.equal(parsePlanFlow({ ...flow(), colour: "red" }).ok, false);
  assert.match((parsePlanFlow("steps: [") as { errors: string[] }).errors[0], /^Not valid JSON or YAML: /);
  assert.deepEqual(parsePlanFlow("id: x\nplans: []"), { ok: false, errors: ["No plan flow found"] });
});

test("times one run: a stop on each card, the lines after it as the work moves on, and the last ones as it ends", () => {
  const layout = layoutPlanGraph(flow());
  const { nodes, lines } = planTimeline(layout);
  assert.equal(nodes.length, 6);
  assert.equal(nodes[0].arrive, 300);
  assert.ok(nodes.every(({ arrive, leave }, i) => leave - arrive === 900 && (i === 0 || arrive > nodes[i - 1].leave)));
  // From one card's centre to the next at half a pixel per millisecond.
  assert.equal(nodes[1].arrive - nodes[0].leave, (layout.nodes[1].x - layout.nodes[0].x) * 2);
  lines.slice(0, -1).forEach((at, i) => assert.ok(at > nodes[i].leave && at < nodes[i + 1].arrive));
  assert.equal(lines.at(-1), nodes.at(-1)!.leave, "the way back lights as the run ends");
  assert.ok(nodes.at(-1)!.leave < LONGEST_RUN);
  // Every line and label belongs to a card the work leaves by it.
  for (const { after } of [...layout.edges, ...layout.pills]) assert.ok(lines[after] > 0);
});

test("takes as many cards as the team lead writes, and runs a long flow faster instead of longer", () => {
  const { nodes } = planTimeline(layoutPlanGraph({ ...flow(), steps: [...flow().steps, ...flow().steps, ...flow().steps] }));
  assert.equal(nodes.length, 18);
  const total = nodes.at(-1)!.leave;
  assert.ok(Math.abs(total - LONGEST_RUN) <= 2, `ran ${total}ms`);
  assert.ok(nodes.every(({ arrive, leave }, i) => leave > arrive && (i === 0 || arrive >= nodes[i - 1].leave)));
});

test("still draws a flow saved in an earlier format with phases, as an overview", () => {
  // Before the overview: few steps, each with a description, kept as they are.
  const detailed = {
    scope: "Technical SEO for www.example.com.", notes: ["No search property yet."],
    phases: [{ name: "Baseline", when: "Weeks 0-2", steps: [
      { title: "Speed baseline", text: "Dated mobile lab LCP.", agent: "technical-seo-analyst", glyph: "speed", handoff: "Baseline",
        milestone: "First deliverable", from: [1] },
      { title: "Search Console", text: "Confirm the property.", agent: "orchestrator", tool: "google-search-console", repeat: "Weekly",
        chips: ["Robots"] },
    ] }],
    goal: { text: "Independent practices reach fast, indexed pages whose markup matches the facts.", measures: ["Indexed pages"] },
  };
  assert.equal(parsePlanFlow(detailed).ok, false, "writing a flow accepts only the current format");
  assert.deepEqual(readSavedPlanFlow({ id: "technical-seo", plans: ["…"], flow: detailed }), { ok: true, flow: {
    steps: [
      { title: "Speed baseline", text: "Dated mobile lab LCP.", agent: "technical-seo-analyst", glyph: "speed", handoff: "Baseline", from: [1] },
      { title: "Search Console", text: "Confirm the property.", agent: "orchestrator", tool: "google-search-console", when: "Weekly" },
    ],
    goal: "Independent practices reach fast, indexed pages whose markup matches the facts.",
  } });
  // Phases of steps without descriptions, or too many steps, become one card per phase naming its steps.
  const phased = { goal: "Grow.", phases: [
    { name: "Baseline", when: "Weeks 0-2", steps: [
      { title: "Fix the sample", agent: "analyst", glyph: "baseline", from: [1] },
      { title: "Search Console", agent: "orchestrator", tool: "google-search-console", from: [3] },
    ] },
    { name: "Every week", steps: Array.from({ length: 9 }, (_, i) => ({ title: `Weekly check number ${i + 1}`, agent: "analyst", glyph: "re-check" })) },
  ] };
  const read = readSavedPlanFlow(phased);
  assert.ok(read.ok);
  assert.deepEqual(read.flow.steps, [
    { title: "Baseline", text: "Fix the sample and Search Console.", agent: "analyst", tool: "google-search-console", when: "Weeks 0-2", from: [1, 3] },
    { title: "Every week", text: "Weekly check number 1, Weekly check number 2 and 7 more.", agent: "analyst", glyph: "re-check" },
  ]);
  // An old goal longer than a sentence now fits is cut at a word.
  const long = readSavedPlanFlow({ ...detailed, goal: { text: "Reach ".repeat(30) + "the end." } });
  assert.ok(long.ok && long.flow.goal.length <= 120 && long.flow.goal.endsWith("Reach…"));
  // A current flow reads as is, and a broken one still doesn't.
  assert.deepEqual(readSavedPlanFlow(example), parsePlanFlow(example));
  assert.equal(readSavedPlanFlow({ ...detailed, phases: "not a list" }).ok, false);
});
