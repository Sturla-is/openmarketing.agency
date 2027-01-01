/**
 * What the chat page's left column says about the campaigns: each one's state right now (it needs the owner, it is
 * working, or something is set to go out), the line under it, and the campaign that did the most in the last seven
 * days. Built only from the campaign's board and its saved publications; a campaign with nothing to say shows no
 * state, and no campaign is "most active" without work to show for it.
 */

import { campaignWord } from "@/app/onboarding/campaign-look";
import { deliveryCardPublication } from "@/lib/campaigns/campaign-overview";
import { campaignTone } from "@/lib/campaigns/campaign-tone";
import { publicationName, workNames, workWords, type WorkNames } from "@/lib/campaigns/work-words";
import { approvalPath, approvalsPath, blockedTaskPath } from "@/lib/shared/console-links";
import type { HarborTone } from "@/components/design-system";

export type OverviewTask = { id: string; title: string; status: string };
export type OverviewPublication = {
  id: string; campaignId: string; status: string; kind: string; platform: string; at: string | null; deliveryState?: string;
  /** Its title, or the first words of what it says. */
  title: string;
  /** Its delivery stopped for the owner, so Approvals lists it in place of the card that delivers it. */
  held?: boolean;
};
export type OverviewCampaign = {
  id: string; name: string; description?: string; tone?: HarborTone; running: boolean;
  /** The crew's faces by role, the lead first. */
  team: string[];
  /** The board's cards; null when the board couldn't be read. */
  tasks: OverviewTask[] | null;
  /** The board's own key, which the links to its cards carry. */
  board?: string;
  /** How many drafts wait for approval in all: one planned far ahead isn't among the publications. */
  waiting?: number;
};

export type CampaignState = "needs" | "working" | "scheduled";
export type CampaignLine = {
  id: string; name: string; word: string; tone: HarborTone; team: string[];
  state?: CampaignState;
  /** What it is doing, such as "3 drafts need your OK" or the running card's title. */
  line?: string;
  /** With "needs": where the owner does what the line says, and how many of their drafts wait for a yes there. */
  needs?: { href: string; drafts: number };
  /** With "scheduled": what goes out, and when (ISO). */
  next?: { what: string; at: string };
  /** Posts and replies sent in the last seven days, and the drafts that aren't approved yet. */
  week: { sent: number; drafts: number; replies: number };
  /** How much it did in the last seven days: what it sent, and its drafts for a day since then. An old draft is no work of this week. */
  active: number;
};

const week = 7 * 24 * 60 * 60 * 1000;
const kinds: Record<string, string> = {
  post: "post", reply: "Reply", "directory-listing": "Listing", "product-launch": "Launch", "pull-request": "Change",
  "profile-update": "Profile change",
};
const platforms: Record<string, string> = {
  linkedin: "LinkedIn", x: "X", twitter: "X", instagram: "Instagram", facebook: "Facebook", reddit: "Reddit", tiktok: "TikTok",
  youtube: "YouTube", threads: "Threads", bluesky: "Bluesky", wordpress: "WordPress", ghost: "Ghost", webflow: "Webflow",
};

/** "LinkedIn post", "Reply", "Listing": what a publication is, as the list names it. */
export function publicationLabel({ kind, platform }: Pick<OverviewPublication, "kind" | "platform">) {
  if (kind !== "post") return kinds[kind] ?? "Post";
  const where = platforms[platform.toLowerCase()];
  return where ? `${where} post` : "Post";
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** Where the owner answers a blocked card: on what it delivers when that is what Approvals lists, else on the card. */
function cardHref(campaign: OverviewCampaign, card: OverviewTask, own: OverviewPublication[]) {
  // A card's second run has its number after the ID.
  const delivers = deliveryCardPublication(card.title.replace(/ #\d+$/, ""));
  const held = own.find((item) => item.held && item.id === delivers);
  if (held) return approvalPath(campaign.id, held.id);
  return campaign.board ? blockedTaskPath(campaign.board, card.id) : approvalsPath(campaign.id);
}

/**
 * What a campaign waits for from its owner, in the list's words, with the way to it: its drafts first, then a card its
 * agents stopped on, then a delivery that is stuck. One thing opens by itself, several open the campaign's approvals.
 */
function waitsFor(campaign: OverviewCampaign, own: OverviewPublication[], names: WorkNames) {
  const open = (items: OverviewPublication[], count: number) =>
    count === 1 && items.length === 1 ? approvalPath(campaign.id, items[0].id) : approvalsPath(campaign.id);
  const pending = own.filter(({ status }) => status === "pending_approval");
  const drafts = Math.max(campaign.waiting ?? 0, pending.length);
  if (drafts) return { line: `${plural(drafts, "draft needs", "drafts need")} your OK`, needs: { href: open(pending, drafts), drafts } };
  const blocked = campaign.tasks?.find(({ status }) => status === "blocked");
  if (blocked) return { line: workWords(blocked.title, "next", names), needs: { href: cardHref(campaign, blocked, own), drafts } };
  const stuck = own.filter(({ deliveryState }) => deliveryState === "blocked");
  return stuck.length
    ? { line: `${plural(stuck.length, "post is", "posts are")} stuck`, needs: { href: open(stuck, stuck.length), drafts } } : undefined;
}

export function campaignLines(campaigns: OverviewCampaign[], publications: OverviewPublication[], now: number): CampaignLine[] {
  return campaigns.map((campaign) => {
    const own = publications.filter(({ campaignId }) => campaignId === campaign.id);
    const at = (item: OverviewPublication) => item.at ? Date.parse(item.at) : NaN;
    const thisWeek = own.filter((item) => at(item) >= now - week && at(item) <= now);
    const sent = thisWeek.filter(({ status }) => status === "published");
    const drafts = own.filter(({ status }) => status === "draft" || status === "pending_approval");
    const running = campaign.tasks?.filter(({ status }) => status === "running") ?? [];
    const names = workNames(Object.fromEntries(own.map((item) =>
      [item.id, publicationName({ ...item, title: item.title || publicationLabel(item) })])), campaign.tasks ?? undefined);
    const next = own.filter((item) => (item.status === "approved" || item.status === "publishing") && at(item) > now)
      .sort((a, b) => at(a) - at(b))[0];
    const word = campaignWord(campaign.name, campaign.description);
    const base = {
      id: campaign.id, name: campaign.name, word, tone: campaignTone(campaign), team: campaign.team,
      week: {
        sent: sent.filter(({ kind }) => kind !== "reply").length,
        replies: sent.filter(({ kind }) => kind === "reply").length,
        // A draft's date is the day it is planned for, so the week it was made in can't be told: every open one counts.
        drafts: Math.max(campaign.waiting ?? 0, drafts.length),
      },
      active: sent.length + drafts.filter((item) => at(item) >= now - week).length,
    };
    const waits = waitsFor(campaign, own, names);
    if (waits) return { ...base, state: "needs" as const, ...waits };
    if (campaign.running && running.length) return { ...base, state: "working" as const, line: workWords(running[0].title, "now", names) };
    if (next?.at) return { ...base, state: "scheduled" as const, next: { what: publicationLabel(next), at: next.at } };
    return base;
  });
}

/** The campaign that did the most this week; none when no campaign did anything. */
export function mostActive(lines: CampaignLine[]) {
  const best = lines.reduce<CampaignLine | undefined>((top, line) => !top || line.active > top.active ? line : top, undefined);
  return best && best.active > 0 ? best : undefined;
}
