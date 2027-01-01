/** What an empty chat beside a page offers to start from: what it was opened for, else the page's own requests, else the general ones. */

import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import Module, { createRequire } from "node:module";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { CampaignChat } from "../components/chat/campaign-chat-context";
import { newEventTopic } from "../lib/campaigns/new-event";
import { pageRequests } from "../lib/chat/page-requests";

const require = createRequire(import.meta.url);
/** Stand-ins for what only runs inside Next.js: server actions and the router. */
const actions = new Proxy({}, { get: () => async () => ({}) });
for (const [path, exports] of Object.entries<Record<string, unknown>>({
  "server-only": {},
  ...Object.fromEntries(readdirSync(new URL("../app/actions/", import.meta.url)).map((file) => ["../app/actions/" + file, actions])),
  "next/navigation": { usePathname: () => "/calendar", useRouter: () => ({ refresh() {}, push() {}, replace() {} }), useSearchParams: () => new URLSearchParams() },
})) {
  const resolved = require.resolve(path);
  const stub = new Module(resolved);
  stub.exports = exports;
  stub.loaded = true;
  require.cache[resolved] = stub;
}
(Module as unknown as { _extensions: Record<string, (module: { exports: unknown }) => void> })._extensions[".css"] = (module) => { module.exports = {}; };
const { CampaignChatContext } = require("../components/chat/campaign-chat-context") as typeof import("../components/chat/campaign-chat-context");
const { HermesChat } = require("../components/chat/hermes-chat") as typeof import("../components/chat/hermes-chat");

/** The requests an empty chat shows, and the line over them. */
function offered(chat: Partial<CampaignChat>) {
  const html = renderToStaticMarkup(createElement(CampaignChatContext.Provider, {
    value: { crew: [], expanded: false, toggleExpanded: () => undefined, fixed: true, agentName: "OMA", history: true, ...chat },
  }, createElement(HermesChat, { status: { ready: true }, history: { chats: [] } } as unknown as Parameters<typeof HermesChat>[0])));
  return { line: /<p>([^<]*)<\/p><\/div><ul/.exec(html)?.[1], requests: [...html.matchAll(/<\/svg><span>([^<]+)<\/span>/g)].map(([, text]) => text) };
}

test("beside the Calendar an empty chat offers what one does with a calendar", () => {
  const { line, requests } = offered({ side: { mode: "panel", page: "Calendar", requests: pageRequests.calendar } });
  assert.equal(line, "What can I help with on Calendar?");
  assert.deepEqual(requests, ["Add a post on Tuesday", "Move a post to another day", "Fill next week"]);
});

test("a chat opened for a new event asks about it first, and a page without requests of its own offers the general ones", () => {
  const { line, requests } = offered({
    side: { mode: "panel", page: "Calendar", requests: pageRequests.calendar }, about: { ...newEventTopic("January 2027", "UTC", "January 2027"), key: 1 },
  });
  assert.equal(line, "What should go out, and when?");
  assert.equal(requests[0], "A LinkedIn post on Tuesday morning");
  assert.ok(offered({ side: { mode: "panel", page: "Brand", requests: pageRequests.brand } }).requests.includes("Draft the next post"));
});
