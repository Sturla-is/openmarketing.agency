/** The desktop app's words in a view outside the Console's shell, and on a page that shows what it read before. */

import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import Module, { createRequire } from "node:module";
import { test } from "node:test";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { stillStarting } from "../lib/desktop/plain-words";
import { guidedCampaign } from "../lib/onboarding/first-campaign";

const require = createRequire(import.meta.url);
const actions = new Proxy({}, { get: () => async () => ({}) });
/** What a page's own reading ended with. Only a browser starts it. */
let feed: object | undefined;
for (const [path, exports] of Object.entries<Record<string, unknown>>({
  "server-only": {},
  ...Object.fromEntries(readdirSync(new URL("../app/actions/", import.meta.url)).map((file) => ["../app/actions/" + file, actions])),
  "next/navigation": { usePathname: () => "/onboarding/plan", useRouter: () => ({ refresh() {}, push() {}, replace() {} }), useSearchParams: () => new URLSearchParams() },
  "../lib/campaigns/use-campaign-tools.ts": { useCampaignTools: (_id: string, _initial: unknown, failure: string) =>
    ({ status: { loading: false, error: failure }, refresh() {}, expectSignIn() {} }) },
  "../components/campaigns/use-campaign-feed.ts": { useCampaignFeed: (path: string) => path.endsWith("/progress") ? feed : undefined },
})) {
  const resolved = require.resolve(path);
  const stub = new Module(resolved);
  stub.exports = exports;
  stub.loaded = true;
  require.cache[resolved] = stub;
}
(Module as unknown as { _extensions: Record<string, (module: { exports: unknown }) => void> })._extensions[".css"] = (module) => { module.exports = {}; };

const { DesktopMode } = require("../components/shell/desktop-mode") as typeof import("../components/shell/desktop-mode");
const { GuideView } = require("../app/onboarding/plan/guide-view") as typeof import("../app/onboarding/plan/guide-view");
const { CampaignProgress } = require("../components/campaigns/campaign-progress") as typeof import("../components/campaigns/campaign-progress");

const times = (html: string, part: string) => html.split(part).length - 1;

test("setup's Connect step says in plain words that its tools couldn't be checked", () => {
  const campaign = guidedCampaign({ id: "listings", name: "Directory Listings", description: "", orchestrator: "listings__orchestrator",
    agentIds: ["listings__orchestrator"], playFlow: { goal: "Be found.", steps: [{ title: "Listings", text: "Finds them.", agent: "researcher", glyph: "baseline" }] } }, "installed");
  const view = (desktop: boolean) => renderToStaticMarkup(createElement(GuideView, {
    desktop, version: "1", status: { ready: true }, history: { chats: [] },
    screen: { guide: { chat: "00000000-0000-4000-8000-000000000000", campaign: campaign.id, shown: [0, 0, 0, 0] }, site: "example.com", ideas: [], campaign, revising: false, arriving: false },
  } satisfies ComponentProps<typeof GuideView>));
  const app = view(true);
  assert.equal(times(app, "Couldn’t check the tools. Try again."), 1);
  assert.doesNotMatch(app, /oma-agent/);
  assert.equal(times(view(false), "Couldn’t check the tools. Check that oma-agent is running, then try again."), 1);
});

test("the Tasks page says that its list is the last one it read while OMA starts", () => {
  const progress = (desktop: boolean, error: string, data?: object) => {
    feed = { path: "", error, data, updatedAt: 1 };
    return renderToStaticMarkup(createElement(DesktopMode.Provider, { value: desktop },
      createElement(CampaignProgress, { campaign: "listings", agents: {}, kanban: { state: "unavailable" } })));
  };
  const read = { board: { state: "ready", tasks: [] }, schedule: { state: "ready", jobs: [] }, publications: { state: "ready", items: [] } };
  const last = "Showing the last available progress.";
  const app = progress(true, stillStarting, read);
  assert.deepEqual([times(app, stillStarting), times(app, last), times(app, "No tasks yet.")], [1, 1, 1]);
  assert.equal(times(progress(true, stillStarting), last), 0, "nothing was read before");
  assert.ok(progress(false, "The workspace is off.", read).includes(`The workspace is off. ${last}</p>`));
});
