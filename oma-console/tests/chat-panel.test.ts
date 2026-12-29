/** Verifies the addresses between a console page and the workspace chat on its own page. */

import assert from "node:assert/strict";
import { test } from "node:test";

import { chatPageHref } from "../lib/chat/chat-panel";

const chat = "0b7c8d5e-3f1a-4c2b-9d6e-7a8b9c0d1e2f";

test("Expand chat opens the same chat on its own page, with the page it left as the way back", () => {
  assert.equal(chatPageHref("/campaigns", `chat=${chat}`, chat), `/home?chat=${chat}&from=%2Fcampaigns`);
  assert.equal(chatPageHref("/approvals", `campaign=launch&chat=${chat}`, chat), `/home?chat=${chat}&from=%2Fapprovals%3Fcampaign%3Dlaunch`,
    "the page keeps its own view; its chat goes separately");
  assert.equal(chatPageHref("/campaigns", "", null), "/home?from=%2Fcampaigns", "with no chat open, the page starts on the newest");
});
