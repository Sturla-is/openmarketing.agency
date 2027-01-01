/**
 * The words for the cards OMA writes for its own agents. Their titles name what they are about by its ID, such as
 * "Publish publication 05ace51f…" or "Follow up on completed task t_6e20d499", which nobody can read. Each is named here
 * for the post, listing or task it is about, as something to do, going on or done.
 */

import { answersSomeone, blogs, draftHeadline, draftShape, draftSummary, newsletters } from "@/lib/publications/draft-identity";
import { platformName } from "@/lib/publications/publication-labels";
import type { CampaignPublication } from "@/lib/server/publications/agent-publications";

/** How a publication goes out, which picks its words. */
type Act = "listing" | "launch" | "profile" | "change" | "send" | "publish" | "post";
export type PublicationName = {
  act: Act;
  /** Its title or first words, or the directory, board or network a listing, launch or profile is on. */
  title: string;
  /** The title says what it is, such as "reply to @dana_ships", rather than what it says. */
  plain?: boolean;
  /** Where it goes, when the campaign has the same words for another place too. */
  on?: string;
  /** It went out. */
  out: boolean;
  /** When it went out, in whole seconds, as the board's cards have their times. */
  outAt?: number;
};
/** What a campaign's publications and tasks are called, by ID. */
export type WorkNames = { publications?: Record<string, PublicationName>; tasks?: Record<string, string> };
/** Whether the work is still to do, going on now or over. */
export type WorkState = "next" | "now" | "done";

/** OMA names a publisher's delivery card with its publication's ID, such as "Publish publication 05ace51f…". */
export const deliveryCard = /^(Publish publication|Submit directory listing|Launch product|Open pull request|Send message) ([0-9a-f]{32})$/;
/** The team lead's card for what a finished task leads to, and the one for a task that stopped. */
const followUpCard = /^Follow up on completed task (t_[0-9a-f]+)$/;
const stuckCard = /^Check why (t_[0-9a-f]+) is blocked$/;
/** The card for what people sent through a tool, and the one that sets OMA up to notice it: each names the tool by its ID. */
const watchCard = /^(New activity: \d+ items? on|Set up the activity watcher for) ([a-z0-9][a-z0-9-]*(?:, [a-z0-9][a-z0-9-]*)*)$/;
/** A task's second run keeps the title, with its number: "Submit directory listing 6149… #2". */
const runNumber = / #\d+$/;

const videos = new Set(["youtube", "tiktok"]);

function act({ kind, platform }: { kind: string; platform: string }): Act {
  if (kind === "directory-listing") return "listing";
  if (kind === "product-launch") return "launch";
  if (kind === "profile-update") return "profile";
  if (kind === "pull-request") return "change";
  if (newsletters.has(platform)) return "send";
  return blogs.has(platform) || (kind === "post" && videos.has(platform)) ? "publish" : "post";
}

/** What a publication is called, from its kind, where it goes and its title. */
export function publicationName(item: {
  kind: string; platform: string; status: string; title: string; plain?: boolean; publishedAt?: string;
}): PublicationName {
  const way = act(item);
  const place = way === "listing" || way === "launch" || way === "profile";
  const outAt = Math.floor(Date.parse(item.publishedAt ?? "") / 1000);
  return { act: way, title: place ? platformName(item.platform) : item.title, out: item.status === "published",
    ...(outAt > 0 && { outAt }), ...(item.plain && !place && { plain: true }) };
}

const lowerFirst = (words: string) => words[0].toLowerCase() + words.slice(1);

/**
 * Each publication's name, by its ID. What answers someone, or is written to one person, goes by whom it is for. The same
 * words for two places, such as X and LinkedIn, say which one each is for.
 */
export function publicationNames(publications: CampaignPublication[]): Record<string, PublicationName> {
  const named = publications.map((item) => {
    const shape = draftShape(item);
    const plain = answersSomeone(shape) || shape === "email";
    const name = publicationName({ kind: item.kind, platform: item.platform, status: item.status, plain, publishedAt: item.result?.publishedAt,
      title: plain ? lowerFirst(draftHeadline(item)) : draftSummary(item) });
    return { id: item.id, name, words: `${name.act} ${name.title}`, place: platformName(item.platform) };
  });
  const places = new Map<string, Set<string>>();
  for (const { words, place } of named) places.set(words, (places.get(words) ?? new Set()).add(place));
  return Object.fromEntries(named.map(({ id, name, words, place }) => [id, places.get(words)!.size > 1 ? { ...name, on: place } : name]));
}

/** The names a board's tasks and the campaign's publications give its work. */
export function workNames(publications: Record<string, PublicationName> | undefined, tasks: { id: string; title: string }[] = []): WorkNames {
  return { publications, tasks: Object.fromEntries(tasks.map(({ id, title }) => [id, title])) };
}

const verbs: Record<"change" | "send" | "publish" | "post", Record<WorkState, string>> = {
  change: { next: "Open the pull request", now: "Opening the pull request", done: "Opened the pull request" },
  send: { next: "Send", now: "Sending", done: "Sent" },
  publish: { next: "Publish", now: "Publishing", done: "Published" },
  post: { next: "Post", now: "Posting", done: "Posted" },
};
/** A delivery card whose publication can't be read, by how its title starts. */
const unnamed: Record<string, Record<WorkState, string>> = {
  "Publish publication": { next: "Publish an approved post", now: "Publishing an approved post", done: "Worked on an approved post" },
  "Submit directory listing": { next: "Submit an approved listing", now: "Submitting an approved listing", done: "Worked on an approved listing" },
  "Launch product": { next: "Launch the approved product", now: "Launching the approved product", done: "Worked on the approved launch" },
  "Open pull request": {
    next: "Open the approved pull request", now: "Opening the approved pull request", done: "Worked on the approved pull request",
  },
  "Send message": { next: "Send the approved message", now: "Sending the approved message", done: "Worked on the approved message" },
};

/**
 * Whether a post was out once a run or a card about it was over, at `over` in seconds. A delivery that stops gets another
 * card with the same title: when that one sends the post, the first still didn't.
 */
const outBy = ({ out, outAt }: PublicationName, over?: number | null) => out && !(over && outAt && over < outAt);

function deliveryWords(card: string, at: WorkState, item: PublicationName | undefined, over?: number | null) {
  if (!item) return unnamed[card][at];
  const { title } = item;
  const out = outBy(item, over);
  // The agent's run goes on for a moment after the post went out.
  const state = at === "now" && out ? "done" : at;
  if (item.act === "listing") {
    return state === "next" ? `Submit the ${title} listing` : state === "now" ? `Submitting the ${title} listing`
      : out ? `Submitted the ${title} listing` : `Worked on the ${title} listing`;
  }
  if (item.act === "launch") {
    return state === "next" ? `Launch on ${title}` : state === "now" ? `Launching on ${title}`
      : out ? `Launched on ${title}` : `Worked on the ${title} launch`;
  }
  if (item.act === "profile") {
    return state === "next" ? `Update your ${title} profile` : state === "now" ? `Updating your ${title} profile`
      : out ? `Updated your ${title} profile` : `Worked on your ${title} profile`;
  }
  // A run that is over didn't always get it out: the directory was down, or the owner still had something to do.
  return `${state === "done" && !out ? "Worked on" : verbs[item.act][state]} ${item.plain ? `the ${title}` : quoted(title)}${
    item.on ? ` on ${item.on}` : ""}`;
}

/** Words in quotes, with any quotes inside them as single ones: “Publish ‘Five ad libraries’”. */
export const quoted = (words: string) => `“${words.replaceAll("“", "‘").replaceAll("”", "’")}”`;

/** The task a card is about, as something to do; nothing when it isn't known, or has no title. */
function about(id: string, names: WorkNames | undefined) {
  const title = names?.tasks?.[id]?.trim();
  return title && !followUpCard.test(title) && !stuckCard.test(title) ? quoted(workWords(title, "next", names)) : undefined;
}

const oneLine = (title: string) => title.trim().replace(/\s+/g, " ");

/** The task that the team lead's card looks at, now that it is finished: one comes after nearly every piece of work. */
export const followedTask = (title: string) => followUpCard.exec(oneLine(title).replace(runNumber, ""))?.[1];

/** The publication that a delivery card is there to send, and whether it was out once that card's work was over. */
export function delivers(title: string, names?: WorkNames, over?: number | null): { id: string; out: boolean } | undefined {
  const id = deliveryCard.exec(oneLine(title).replace(runNumber, ""))?.[2];
  const item = id ? names?.publications?.[id] : undefined;
  return id ? { id, out: Boolean(item && outBy(item, over)) } : undefined;
}

/**
 * A task's title as a person reads it. Words an agent or a person wrote stay as they are. `over` is when work that is done
 * was over, in seconds, which tells the try that sent a post from one that stopped before it.
 */
export function workWords(title: string, state: WorkState, names?: WorkNames, over?: number | null): string {
  const text = oneLine(title);
  const card = text.replace(runNumber, "");
  const delivery = deliveryCard.exec(card);
  if (delivery) return deliveryWords(delivery[1], state, names?.publications?.[delivery[2]], over);
  const followed = followUpCard.exec(card);
  if (followed) {
    const task = about(followed[1], names);
    if (state === "next") return task ? `Check ${task} and plan what’s next` : "Check finished work and plan what’s next";
    if (state === "now") return task ? `Checking ${task}` : "Checking finished work and planning what’s next";
    return task ? `Checked ${task}` : "Checked finished work and planned what’s next";
  }
  const stuck = stuckCard.exec(card);
  if (stuck) {
    const task = about(stuck[1], names) ?? "a task";
    return state === "done" ? `Looked into why ${task} was stuck` : `${state === "now" ? "Looking" : "Look"} into why ${task} is stuck`;
  }
  const watched = watchCard.exec(card);
  if (watched) return `${watched[1]} ${watched[2].split(", ").map(platformName).join(", ")}`;
  if (card === text) return text;
  // The number of a second run is not part of the task's own title; "Write the weekly post #2" can be a task of its own.
  const titles = new Set(Object.values(names?.tasks ?? {}).map(oneLine));
  return titles.has(card) && !titles.has(text) ? card : text;
}
