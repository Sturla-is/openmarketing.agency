import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { addCampaignToolWithConnection, saveCampaignIntegrationConnection, updateCampaignIntegrations } from "../lib/server/agent/agent-workspace";

const seen = "a".repeat(64);
const now = "b".repeat(64);
const latest = { latest: true };
const stale = { status: 409, message: "This campaign changed. Reload its tools and try again." };
const binding = { source: "composio" };

test("an owner's tool change goes through when the campaign changed since the page read it", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "oma-"));
  const previous = process.env.OMA_WORKSPACE_SOCKET;
  const sent: { part?: string; revision: string }[] = [];
  let refuse: (revision: string, count: number) => { status: number; message: string } | undefined = () => undefined;
  const server = createServer(async (req, res) => {
    if (req.url === "/workspace") {
      res.end(JSON.stringify({ brands: [], playbooks: [], agents: [], skipped: 0, campaigns: [{
        id: "demo", name: "Demo", description: "", playbookId: "", version: "", orchestrator: "", agentIds: [], goals: [], plans: [], board: "",
        configuration: { revision: now, provider: "", modelId: "", baseUrl: "", hasModelKey: false },
      }] }));
      return;
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    const { revision } = JSON.parse(body);
    sent.push({ part: req.url?.split("/").pop(), revision });
    const error = refuse(revision, sent.length);
    res.writeHead(error?.status ?? 200).end(JSON.stringify(error ? { message: error.message } : { revision: now }));
  });
  t.after(async () => {
    if (previous === undefined) delete process.env.OMA_WORKSPACE_SOCKET;
    else process.env.OMA_WORKSPACE_SOCKET = previous;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  });
  const socket = join(dir, "ws");
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(socket, resolve));
  process.env.OMA_WORKSPACE_SOCKET = socket;

  const remove = { revision: seen, integration_id: "you", action: "remove" };
  const connect = { revision: seen, integration_id: "you", binding };
  const whenStale = (revision: string) => revision === seen ? stale : undefined;

  refuse = whenStale;
  assert.deepEqual(await updateCampaignIntegrations("demo", remove, latest), { staged: true });
  assert.deepEqual(sent.splice(0).map(({ revision }) => revision), [seen, now], "tried again on the campaign as it is now");
  assert.deepEqual(await saveCampaignIntegrationConnection("demo", connect, latest), { staged: true });
  assert.deepEqual(sent.splice(0).map(({ revision }) => revision), [seen, now]);
  assert.deepEqual(await addCampaignToolWithConnection("demo", connect, latest), { staged: true });
  assert.deepEqual(sent.splice(0).map(({ part }) => part), ["integrations", "integrations", "integration-connection"], "the tool is added once");

  // Another check or campaign operation is running for a moment.
  refuse = (_, count) => count < 3 ? { status: 429, message: "Another integration check is running. Try again in a moment." } : undefined;
  assert.deepEqual(await saveCampaignIntegrationConnection("demo", connect, latest), { staged: true });
  assert.equal(sent.splice(0).length, 3);

  // Already as the owner wants it.
  refuse = () => ({ status: 409, message: "This tool was already removed. Reload its tools." });
  assert.deepEqual(await updateCampaignIntegrations("demo", remove, latest), { staged: true });
  assert.equal(sent.splice(0).length, 1);

  // A real refusal isn't tried again.
  refuse = () => ({ status: 422, message: "Choose a tool from the catalog." });
  await assert.rejects(updateCampaignIntegrations("demo", remove, latest), { status: 422 });
  assert.equal(sent.splice(0).length, 1);

  // An MCP client sends the revision it read, and has to read the campaign again.
  refuse = whenStale;
  await assert.rejects(updateCampaignIntegrations("demo", remove), stale);
  await assert.rejects(saveCampaignIntegrationConnection("demo", connect), { status: 409 });
  assert.equal(sent.splice(0).length, 2);

  // One that never settles ends with something the owner can do.
  refuse = () => stale;
  await assert.rejects(updateCampaignIntegrations("demo", remove, latest), { status: 503, message: "OMA is still working on this campaign. Try again in a moment." });
  assert.equal(sent.length, 6);
});
