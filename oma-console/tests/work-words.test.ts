import assert from "node:assert/strict";
import test from "node:test";

import { activityDays, foldActivity, runResult, taskTitle, type ActivityRow } from "../lib/campaigns/campaign-overview";
import { agentDisplayName } from "../lib/campaigns/agent-name";
import { followedTask, publicationName, publicationNames, workNames, workWords } from "../lib/campaigns/work-words";
import type { CampaignActivityEntry } from "../lib/server/campaigns/campaign-activity";
import type { CampaignPublication } from "../lib/server/publications/agent-publications";

const post = "9f8e7d6c5b4a43210fedcba987654321";
const listing = "1a2b3c4d5e6f40718293a4b5c6d7e8f9";
const launch = "2de88aab70e64758a958a3bb234c9ba7";
const names = workNames({
  [post]: publicationName({ kind: "post", platform: "youtube", status: "published", title: "Ad copy analyzer Short" }),
  [listing]: publicationName({ kind: "directory-listing", platform: "softwaresuggest-com", status: "approved", title: "Listing" }),
  [launch]: publicationName({ kind: "product-launch", platform: "product-hunt", status: "approved", title: "Launch" }),
}, [
  { id: "t_fa76c2dd", title: "Make the cover image for the ad spy tools comparison" },
  { id: "t_00eaeaf6", title: `Publish publication ${post}` },
  { id: "t_11111111", title: "Follow up on completed task t_fa76c2dd" },
]);

test("a delivery card is named for its post or its directory, as something to do, going on or done", () => {
  const card = `Publish publication ${post}`;
  assert.equal(workWords(card, "next", names), "Publish “Ad copy analyzer Short”");
  const going = workNames({ [post]: publicationName({ kind: "post", platform: "youtube", status: "publishing", title: "Ad copy analyzer Short" }) });
  assert.equal(workWords(card, "now", going), "Publishing “Ad copy analyzer Short”");
  assert.equal(workWords(card, "now", names), "Published “Ad copy analyzer Short”", "it is out, though the run isn't over yet");
  assert.equal(workWords(card, "done", names), "Published “Ad copy analyzer Short”");
  assert.equal(workWords(`Submit directory listing ${listing}`, "next", names), "Submit the softwaresuggest.com listing");
  assert.equal(workWords(`Submit directory listing ${listing} #2`, "now", names), "Submitting the softwaresuggest.com listing");
  assert.equal(workWords(`Launch product ${launch}`, "next", names), "Launch on Product Hunt");
});

test("a run that is over says it went out only when it did", () => {
  assert.equal(workWords(`Submit directory listing ${listing}`, "done", names), "Worked on the softwaresuggest.com listing");
  const held = workNames({ [post]: publicationName({ kind: "post", platform: "x", status: "approved", title: "New colours" }) });
  assert.equal(workWords(`Publish publication ${post}`, "done", held), "Worked on “New colours”");
});

test("a try that stopped before the post went out doesn't say it sent it", () => {
  // A delivery that stops gets a second card with the same title, and that one sends the post.
  const sent = (publishedAt?: string) => workNames({ [post]: publicationName({ kind: "post", platform: "x", status: "published", title: "New colours", publishedAt }) });
  const say = (over: string | undefined, publishedAt?: string) =>
    workWords(`Publish publication ${post}`, "done", sent(publishedAt), over === undefined ? undefined : Date.parse(over) / 1000);
  assert.equal(say("2027-01-01T10:47:58Z", "2027-01-01T13:51:40.250Z"), "Worked on “New colours”");
  assert.equal(say("2027-01-01T13:51:54Z", "2027-01-01T13:51:40.250Z"), "Posted “New colours”");
  assert.equal(say("2027-01-01T13:51:40Z", "2027-01-01T13:51:40.250Z"), "Posted “New colours”", "a card's time has no part of a second");
  assert.equal(say(undefined, "2027-01-01T13:51:40Z"), "Posted “New colours”");
  assert.equal(say("2027-01-01T10:47:58Z"), "Posted “New colours”", "when it went out isn't known");
});

test("a post without a title goes by its first words, and a reply, an email or a profile by what it is", () => {
  const account = { id: "adlume", displayName: "Adlume", handle: "useadlume" };
  const draft = (id: string, fields: Partial<CampaignPublication>) => ({
    id, platform: "x", kind: "post", status: "approved", account, content: { text: "", media: [] }, ...fields,
  }) as CampaignPublication;
  const words = publicationNames([
    draft("1".repeat(32), { content: { text: "Most ad libraries hide the date. Here is where to find it.", media: [] } }),
    draft("2".repeat(32), { kind: "reply", target: { authorName: "Dana", handle: "dana_ships", text: "Which tool?", title: "", community: "" } as never }),
    draft("3".repeat(32), { kind: "profile-update" }),
  ]);
  const say = (digit: string, state: "next" | "done") => workWords(`Publish publication ${digit.repeat(32)}`, state, { publications: words });
  assert.equal(say("1", "next"), "Post “Most ad libraries hide the date. Here is where to find it.”");
  assert.equal(say("2", "next"), "Post the reply to @dana_ships");
  assert.equal(say("2", "done"), "Worked on the reply to @dana_ships");
  assert.equal(say("3", "next"), "Update your X profile");

  // The same words for two places say which is which; a second draft for the same place doesn't.
  const [onX, onLinkedIn, again, other] = ["4", "5", "6", "7"].map((digit) => digit.repeat(32));
  const text = { content: { text: "Dark mode is out.", media: [] } };
  const both = { publications: publicationNames([draft(onX, text), draft(onLinkedIn, { ...text, platform: "linkedin" }), draft(again, text),
    draft(other, { content: { text: "Dark mode is next.", media: [] } })]) };
  assert.deepEqual([onX, onLinkedIn, again, other].map((id) => workWords(`Publish publication ${id}`, "next", both)),
    ["Post “Dark mode is out.” on X", "Post “Dark mode is out.” on LinkedIn", "Post “Dark mode is out.” on X", "Post “Dark mode is next.”"]);
  const replaced = { publications: publicationNames([draft(onX, { ...text, status: "failed" }), draft(again, text)]) };
  assert.equal(workWords(`Publish publication ${again}`, "next", replaced), "Post “Dark mode is out.”");
});

test("a publication that can't be read leaves the step, never its ID", () => {
  const cards = ["Publish publication", "Submit directory listing", "Launch product", "Open pull request", "Send message"];
  for (const card of cards) for (const state of ["next", "now", "done"] as const) {
    assert.doesNotMatch(workWords(`${card} ${post}`, state), /[0-9a-f]{8}/, `${card}, ${state}`);
  }
  assert.equal(taskTitle(`Send message ${post}`), "Send the approved message");
});

test("the team lead's checks name the task they are about", () => {
  assert.equal(workWords("Follow up on completed task t_fa76c2dd", "done", names),
    "Checked “Make the cover image for the ad spy tools comparison”");
  assert.equal(workWords("Follow up on completed task t_00eaeaf6", "done", names),
    "Checked “Publish ‘Ad copy analyzer Short’”", "a title in quotes inside another");
  assert.equal(workWords("Follow up on completed task t_deadbeef", "done", names), "Checked finished work and planned what’s next");
  assert.equal(workWords("Follow up on completed task t_11111111", "now", names), "Checking finished work and planning what’s next",
    "a check of a check doesn't quote itself");
  assert.equal(workWords("Check why t_fa76c2dd is blocked", "done", names),
    "Looked into why “Make the cover image for the ad spy tools comparison” was stuck");
  assert.equal(workWords("Check why t_deadbeef is blocked", "next"), "Look into why a task is stuck");
});

test("a card about a tool's new activity names the tool as people know it", () => {
  assert.equal(workWords("New activity: 1 item on gmail", "done"), "New activity: 1 item on Gmail");
  assert.equal(workWords("New activity: 4 items on google-search-console, youtube #2", "now"), "New activity: 4 items on Google Search Console, YouTube");
  assert.equal(workWords("Set up the activity watcher for wordpress", "done"), "Set up the activity watcher for WordPress");
  assert.equal(workWords("New activity: 2 items on the launch page", "done"), "New activity: 2 items on the launch page");
});

test("words an agent or a person wrote stay as they are", () => {
  assert.equal(workWords("Research which videos work in this trade now #6", "done", names), "Research which videos work in this trade now #6");
  assert.equal(workWords("  Draft   the plan ", "now"), "Draft the plan");
  assert.equal(workWords("Make the cover image for the ad spy tools comparison #2", "done", names),
    "Make the cover image for the ad spy tools comparison", "a second run of a known task drops its number");
  const weekly = workNames(undefined, [{ id: "t_1", title: "Write the weekly post" }, { id: "t_2", title: "Write the weekly post #2" }]);
  assert.equal(workWords("Write the weekly post #2", "next", weekly), "Write the weekly post #2", "a task of its own keeps its number");
  assert.equal(workWords("Write the weekly post #3", "done", weekly), "Write the weekly post");
  assert.equal(workWords("", "done"), "");
});

const entry = (fields: Partial<CampaignActivityEntry>): CampaignActivityEntry => ({
  kind: "session", category: "worker", profile: "blog__orchestrator", ref: "s1", parent: null, title: "", at: null,
  status: "completed", messages: 4, tools: 2, ...fields,
});

test("the Overview tells what repeats once, and keeps live and stuck work apart", () => {
  const now = new Date(2027, 0, 1, 12, 30);
  const at = (hour: number, minute = 0) => new Date(2027, 0, 1, hour, minute).getTime() / 1000;
  const check = (ref: string, hour: number, fields: Partial<CampaignActivityEntry> = {}) =>
    entry({ ref, at: at(hour, 25), title: "Follow up on completed task t_fa76c2dd", ...fields });
  const another = { title: "Follow up on completed task t_deadbeef" };
  const [day] = activityDays([
    check("live", 12, { status: "" }), check("c1", 11), check("c2", 10), check("bad", 9, { status: "error: no credits" }), check("c3", 8, another),
    entry({ ref: "make", at: at(11, 40), profile: "blog__designer", title: "Make the cover image" }),
    entry({ ref: "w1", at: at(10, 20), profile: "blog__writer" }), entry({ ref: "w2", at: at(10, 10), profile: "blog__writer" }),
  ], { blog__orchestrator: "Team lead" }, now, names);
  const rows = (list: ActivityRow[]) => list.map(({ entry: { ref }, what, told }) => `${ref}: ${told ?? what}`);
  const folded = foldActivity(day.rows);
  assert.deepEqual(rows(folded), [
    "live: Checking “Make the cover image for the ad spy tools comparison”",
    "make: Make the cover image",
    "c1: Checked 2 finished tasks and planned what’s next",
    "w1: Worked on a task · 2 times",
    "bad: Checked “Make the cover image for the ad spy tools comparison”",
  ], "three checks of two tasks");
  assert.equal(folded[2].what, "Checked “Make the cover image for the ad spy tools comparison”", "opened, a row goes by its own words");
  assert.equal(day.rows.length, 8, "the day itself keeps every piece of work");
  assert.equal(followedTask("Follow up on completed task t_fa76c2dd #2"), "t_fa76c2dd");

  const [same] = activityDays([check("c1", 11), check("c2", 10)], { blog__orchestrator: "Team lead" }, now, names);
  assert.deepEqual(rows(foldActivity(same.rows)), ["c1: Checked “Make the cover image for the ad spy tools comparison” · 2 times"]);
});

test("the Overview tells a post that went out once, and never as two", () => {
  const now = new Date(2027, 0, 1, 15, 0);
  const at = (hour: number, minute = 0) => new Date(2027, 0, 1, hour, minute).getTime() / 1000;
  const sent = (platform: string, title: string, hour: number, minute = 0) =>
    publicationName({ kind: "post", platform, status: "published", title, publishedAt: new Date(2027, 0, 1, hour, minute).toISOString() });
  const [colours, x, linkedin, unknown] = ["a", "b", "c", "d"].map((letter) => letter.repeat(32));
  // The run that sent "New colours" went on after its last saved sign of life, at 11:04.
  const posts = workNames({ [colours]: sent("x", "New colours", 11, 5), [x]: sent("x", "Dark mode", 9), [linkedin]: { ...sent("linkedin", "Dark mode", 9), on: "LinkedIn" } });
  const run = (ref: string, hour: number, minute: number, id: string) =>
    entry({ ref, profile: "blog__publisher", at: at(hour, minute), title: `Publish publication ${id}${ref.startsWith("again") ? " #2" : ""}` });
  const [day] = activityDays([run("again-look", 11, 30, colours), run("again-sends", 11, 4, colours), run("stops", 10, 0, colours),
    run("x", 9, 20, x), run("li", 9, 10, linkedin), run("old", 8, 0, unknown), run("older", 7, 0, unknown.replace(/^d/, "e"))], {}, now, posts);
  assert.deepEqual(foldActivity(day.rows).map(({ entry: { ref }, what, told }) => `${ref}: ${told ?? what}`), [
    "again-look: Posted “New colours”",
    "stops: Worked on “New colours”",
    "x: Posted “Dark mode”",
    "li: Posted “Dark mode” on LinkedIn",
    "old: Worked on an approved post",
    "older: Worked on an approved post",
  ]);
});

test("a scheduled run whose message is still on its way is done", () => {
  for (const status of ["", "ok", "delivery_queued"]) assert.deepEqual(runResult(status), { done: true }, status);
  assert.deepEqual(runResult("delivery_failed"), { done: true, problem: "its message wasn’t sent" });
  assert.deepEqual(runResult("incomplete"), { done: false, problem: "didn’t finish" });
});

test("the agent that leads a campaign is the team lead wherever only its ID is known", () => {
  assert.equal(agentDisplayName({ id: "blog__orchestrator", name: "blog__orchestrator" }), "Team lead");
  assert.equal(agentDisplayName({ id: "blog__video-maker", name: "blog__video-maker" }), "Video Maker");
  assert.equal(agentDisplayName({ id: "blog__orchestrator", name: "Blog lead" }), "Blog lead", "a name of its own stays");
});
