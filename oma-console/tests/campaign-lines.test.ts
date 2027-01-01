/**
 * Checks what the Chat page's list and its message are read from: every campaign's board in one read, the drafts the
 * workspace counts, and the listing a stopped delivery waits with.
 */

import assert from "node:assert/strict";
import Module, { createRequire } from "node:module";
import { test, type TestContext } from "node:test";

import type { TonedWorkspace } from "../lib/server/campaigns/campaign-tones";

const require = createRequire(import.meta.url);

/** Puts `exports` in place of a module until the test ends. */
function stub(t: TestContext, path: string, exports: object) {
  const file = require.resolve(path);
  const previous = require.cache[file];
  const replacement = new Module(file);
  replacement.exports = { ...require(file) as object, ...exports };
  replacement.loaded = true;
  require.cache[file] = replacement;
  t.after(() => { if (previous) require.cache[file] = previous; else delete require.cache[file]; });
}

const listing = "1a2b3c4d5e6f40718293a4b5c6d7e8f9";
const saved = (id: string, name: string, waiting?: number) => ({
  id, name, description: "", board: "", orchestrator: `${id}-lead`, agentIds: [], installationState: "installed", lifecycleState: "resumed",
  ...(waiting !== undefined && { state: { awaitingApproval: waiting } }),
});
const workspace = (...campaigns: object[]) => ({ agents: [], campaigns }) as unknown as TonedWorkspace;

/** Reads the lines with the boards and the calendar given; also says how often the boards were asked for. */
async function read(t: TestContext, records: TonedWorkspace, boards: object[] | Error, publications: object[] = []) {
  let reads = 0;
  stub(t, "../lib/server/agent/workspace-tasks.ts", { listWorkspaceTasks: async () => {
    reads += 1;
    if (boards instanceof Error) throw boards;
    return boards;
  } });
  stub(t, "../lib/server/publications/agent-publications.ts", { loadPublicationCalendar: async () => ({ publications }) });
  const file = require.resolve("../lib/server/campaigns/campaign-lines.ts");
  delete require.cache[file];
  t.after(() => { delete require.cache[file]; });
  const { readCampaignLines } = require(file) as typeof import("../lib/server/campaigns/campaign-lines");
  return { ...await readCampaignLines(records), reads };
}

test("one read of the boards gives every campaign its line, and what waits its way in", async (t) => {
  const { lines, reads } = await read(t, workspace(saved("listings", "Listings", 0), saved("posts", "Posts", 2), saved("blog", "Blog", 0)), [
    { slug: "campaign-listings", name: "Listings", unavailable: false, tasks: [
      { id: "t_1", title: `Submit directory listing ${listing}`, status: "blocked" }] },
    { slug: "campaign-blog", name: "Blog", unavailable: false, tasks: [{ id: "t_2", title: "Pick a topic", status: "blocked" }] },
  ], [{ id: listing, campaignId: "listings", status: "approved", kind: "directory-listing", platform: "softwaresuggest-com", at: null, title: "Adlume",
    excerpt: "", deliveryState: "blocked", blocked: { error: "The site asked a question.", nextStep: null, digest: "d" } }]);
  assert.equal(reads, 1);
  assert.deepEqual(lines.map(({ state, line, needs }) => [state, line, needs?.href]), [
    ["needs", "Submit the softwaresuggest.com listing", `/approvals/listings/${listing}`],
    ["needs", "2 drafts need your OK", "/approvals?campaign=posts"],
    ["needs", "Pick a topic", "/approvals?task=campaign-blog%2Ft_2"],
  ]);
});

test("a board that can't be read, or no answer at all, leaves the campaign without a state", async (t) => {
  const records = workspace(saved("blog", "Blog"));
  const { lines: [closed] } = await read(t, records, [{ slug: "campaign-blog", name: "Blog", unavailable: true, tasks: [] }]);
  assert.equal(closed.state, undefined);
  const { lines: [silent] } = await read(t, records, new Error("The agent doesn't answer."));
  assert.equal(silent.state, undefined);
});
