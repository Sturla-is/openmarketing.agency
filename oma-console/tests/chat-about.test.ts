import assert from "node:assert/strict";
import { test } from "node:test";

import { newCampaignTopic } from "../lib/campaigns/new-campaign";
import { newEventTopic } from "../lib/campaigns/new-event";
import { splitAbout } from "../lib/chat/chat-about";
import { draftAboutPrefix } from "../lib/chat/draft-chat";

test("a message about a draft shows the draft's name, not the words sent ahead of it", () => {
  const draft = {
    id: "pub-1", revision: "r2", platform: "newsletter", kind: "newsletter", target: null, answers: [],
    account: { id: "list", displayName: "Readers", handle: "readers" },
    content: { title: "Edition #9", text: "Self-hosting is easier than it looks.\nWhat should change:] is not the end" },
  } as unknown as Parameters<typeof draftAboutPrefix>[0];
  assert.deepEqual(splitAbout(`${draftAboutPrefix(draft)}\n\nMake it shorter`), { about: "Edition #9", text: "Make it shorter" });
  assert.deepEqual(splitAbout(`${draftAboutPrefix(draft, "duplicate")}\n\nTry again`), { about: "Edition #9", text: "Try again" });
});

test("a message about a generated asset names the asset and its version", () => {
  const sent = "[Editing generated asset youtube-tutorials/first-tutorial-provider-setup v1: its files are in "
    + "oma/previews/youtube-tutorials/first-tutorial-provider-setup/v1. Publish the change as the next version of the same "
    + "asset and send me its link.]\n\nwhat is this";
  assert.deepEqual(splitAbout(sent), { about: "First tutorial provider setup · v1", text: "what is this" });
});

test("the first message of a new campaign shows only what the person wrote", () => {
  assert.deepEqual(splitAbout(`${newCampaignTopic.prefix}\n\nGrow my newsletter`), { about: "New campaign", text: "Grow my newsletter" });
});

test("the first message of a new event shows only what the person wrote, and tells OMA the days and the time zone they see", () => {
  const { label, prefix, start } = newEventTopic("the week starting 2027-01-04", "Asia/Kathmandu", "week of Jan 4");
  assert.equal(label, "New event · week of Jan 4", "the chip still says so when the calendar moved on to other days");
  assert.deepEqual(splitAbout(`${prefix}\n\nA post on Tuesday`), { about: "New event", text: "A post on Tuesday" });
  assert.match(prefix, /the week starting 2027-01-04 \(Asia\/Kathmandu\)/);
  assert.equal(start?.text, "What should go out, and when?");
});

test("other messages are left as they are", () => {
  assert.deepEqual(splitAbout("[About the plan] change the dates"), { text: "[About the plan] change the dates" });
  assert.deepEqual(splitAbout("Hello"), { text: "Hello" });
});
