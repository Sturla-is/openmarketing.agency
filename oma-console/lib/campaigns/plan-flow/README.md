# Plan flow

What a campaign does, told as its main loop: a few cards (a short title, one line on what the step does, its tool or an
icon, who does it and how often) joined by lines, coming back round to where the work starts over, under a one-sentence
goal. The team lead writes it next to the plan's long text; the details stay in the plan.

- `spec.ts`: the format (zod): `steps`, each a `title`, a one-line `text`, an `agent`, a `tool` (or up to four) or
  `glyph`, and optionally `when`, `handoff` and the plan items it stands for (`from`); then an optional `loop` label
  and a one-sentence `goal`. Usually four to six steps; any number is accepted.
- `parse.ts`: `parsePlanFlow(input)` reads JSON or YAML text, an object, or a campaign config with a `flow` key.
  `readSavedPlanFlow` also draws a flow saved in an earlier format with phases, condensed to one card per phase.
- `graph.ts`: `layoutPlanGraph(flow, width)` snakes the cards through rows of three from `GRAPH_WIDTH` pixels, of two
  from `graphWidth(2)`, and else one column, with the lines and labels between them. The owner's approval goes on to
  the next step, and their notes go back to the step before it.
- `loop.ts`: `loopStart(flow)` is the card a repeat goes back to, the first that isn't set-up (`when: First`),
  `loopRhythm(flow)` how often it comes round, and `afterLast(flow, who)` both in a sentence, such as "Then the team lead
  picks the next page, and it starts again."
- `timeline.ts`: `planTimeline(layout)` times the Plan tab's single run: when each card lights, and the lines after it.
  A long flow runs faster, never longer than `LONGEST_RUN`.

`example.yaml` is a complete flow. Steps name their agent by the campaign's role (`technical-auditor`), or `you`
for a person's step.

This folder imports nothing from the console, so it can move into its own package. The console draws it with
`components/campaigns/plan/plan-graph.tsx`: in the setup chat, before a campaign starts, and on its Plan tab
(`components/campaigns/plan/plan-flow.tsx`), where the cards are numbered and each opens its part of the plan.
