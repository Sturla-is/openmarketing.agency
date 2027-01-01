/**
 * Checks the plan flow library: reading JSON/YAML, timing the run of a laid-out plan, and saying how it starts again. Its
 * layout is in plan-graph.test.ts.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { afterLast, layoutPlanGraph, LONGEST_RUN, parsePlanFlow, planTimeline, readSavedPlanFlow, type PlanFlow } from "../lib/campaigns/plan-flow";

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
  // At its own pace, with all the time it needs.
  const { nodes, lines } = planTimeline(layout, {}, 20_000);
  assert.equal(nodes.length, 6);
  assert.equal(nodes[0].arrive, 300);
  assert.ok(nodes.every(({ arrive, leave }, i) => leave - arrive === 900 && (i === 0 || arrive > nodes[i - 1].leave)));
  // From one card's centre to the next at half a pixel per millisecond.
  assert.equal(nodes[1].arrive - nodes[0].leave, (layout.nodes[1].x - layout.nodes[0].x) * 2);
  lines.slice(0, -1).forEach((at, i) => assert.ok(at > nodes[i].leave && at < nodes[i + 1].arrive));
  assert.equal(lines.at(-1), nodes.at(-1)!.leave, "the way back lights as the run ends");
  // Every line and label belongs to a card the work leaves by it.
  for (const { after } of [...layout.edges, ...layout.pills]) assert.ok(lines[after] > 0);
});

test("takes as many cards as the team lead writes, and runs a long flow faster instead of longer", () => {
  for (const steps of [flow().steps, [...flow().steps, ...flow().steps, ...flow().steps]]) {
    const { nodes } = planTimeline(layoutPlanGraph({ ...flow(), steps }));
    assert.equal(nodes.length, steps.length);
    const total = nodes.at(-1)!.leave;
    assert.ok(Math.abs(total - LONGEST_RUN) <= 2, `ran ${total}ms`);
    assert.ok(nodes.every(({ arrive, leave }, i) => leave > arrive && (i === 0 || arrive >= nodes[i - 1].leave)));
    // It starts by itself and can't be paused, so with the last card's glow it must be over in five seconds.
    const css = readFileSync(new URL("../components/campaigns/plan/plan-flow.css", import.meta.url), "utf8");
    const glow = Number(/animation: pf-wake ([\d.]+)s/.exec(css)?.[1]) * 1000;
    assert.ok(nodes.at(-1)!.arrive + glow <= 5000, `glows for ${glow}ms`);
  }
});

test("says in a sentence who starts the next round and with what, or that the plan runs once", () => {
  const say = (loop: string | undefined, title: string, text: string, label: string, agent = "someone") =>
    afterLast({ ...flow(), loop, steps: [{ title, text, agent, glyph: "plan" }, flow().steps[1]] }, label);
  const picks = "Picks the one next article from search data.";
  const finds = "Searches short videos daily and picks formats to fill.";
  assert.equal(say("Next page", "Next page", picks, "Team lead"), "Then the team lead picks the next page, and it starts again.");
  assert.equal(say("Next directories", "Today's picks", "Picks the day's free directories.", "Team lead"),
    "Then the team lead picks the next directories, and it starts again.");
  // A label that is a time says when; the card says what happens then.
  assert.equal(say("Next day", "Trends", finds, "Scout"), "The next day, the scout goes back to “Trends”, and it starts again.");
  assert.equal(say("Next week", "Next posts", "Asks four short questions and books them.", "Team lead"),
    "The next week, the team lead moves on to the next posts, and it starts again.");
  assert.equal(say("Every Monday", "Next week's posts", finds, "SEO writer"),
    "Every Monday, the SEO writer goes back to “Next week's posts”, and it starts again.");
  assert.equal(say("Daily", "Inbox", finds, "Scout"), "Every day, the scout goes back to “Inbox”, and it starts again.");
  // A label that says it in another way stays as it is: it is drawn nowhere else on a phone.
  const back = "the scout goes back to “Trends”, and it starts again.";
  for (const label of ["Twice a week", "3 times a week", "A day later", "After 30 days", "Each Monday", "New release", "Next week's plan", "Round two"]) {
    assert.equal(say(label, "Trends", finds, "Scout"), `${label}: ${back}`);
  }
  assert.equal(say("Next idea", "Your ideas", "You send one idea.", "You", "you"), "Then you move on to the next idea, and it starts again.");
  assert.equal(say(undefined, "Account", finds, "Scout"), `It runs once, and ends with “${flow().steps[1].title}”.`);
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
