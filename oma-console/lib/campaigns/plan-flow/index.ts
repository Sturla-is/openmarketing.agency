/**
 * Plan flow: reads a campaign's main loop (JSON or YAML), lays it out and times its one run.
 * `spec` is the format, `parse` reads it, `graph` places its steps as cards with the lines and labels between them,
 * `timeline` times the animation, and `loop` says where a repeat starts over, also in words.
 */

export { glyphStage, glyphStages, isApproval, PERSON, planFlowSchema, stepTools, type Glyph, type GlyphStage, type PlanFlow, type PlanFlowStep } from "./spec";
export { parsePlanFlow, readSavedPlanFlow, type PlanFlowResult } from "./parse";
export { GRAPH_WIDTH, graphWidth, layoutPlanGraph, type FlowBox, type GraphEdge, type GraphNode, type GraphPill, type GraphTone, type PlanGraphLayout } from "./graph";
export { LONGEST_RUN, PACE, planTimeline, type Pace, type PlanTimeline } from "./timeline";
export { afterLast, loopRhythm, loopStart } from "./loop";
