/**
 * What a campaign puts out, in its owner's words, and what its Results tab says with that word: when its first numbers
 * come, and whose pages a measure is about.
 */

import { draftShape, type DraftShape } from "@/lib/publications/draft-identity";
import type { CampaignPublication } from "@/lib/server/publications/agent-publications";
import type { CampaignWork } from "@/lib/server/results/campaign-work";

export type CampaignOutput = "article" | "page" | "post" | "video" | "listing" | "email" | "ad" | "fix" | "launch";

/** What a kind of campaign makes, by the word on its tile (`campaignWord`), when the word says it. */
const outputs: Partial<Record<string, CampaignOutput>> = {
  SEO: "article", AEO: "article", VS: "page", Listings: "listing", Video: "video", Email: "email", Ads: "ad", "Tech SEO": "fix", Launch: "launch",
};
/** What a draft is, for a campaign whose word doesn't say: outreach may send emails, and tutorials be videos or articles. */
const drafts: Partial<Record<DraftShape, CampaignOutput>> = {
  article: "article", video: "video", newsletter: "email", email: "email", listing: "listing", post: "post", thread: "post", carousel: "post",
};

/** A launch on a launch site, or the film made for it. */
const ofLaunch = ({ kind, launchFilm }: CampaignPublication) => kind === "product-launch" || launchFilm === true;

export function campaignOutput(word: string, publications: CampaignPublication[]): CampaignOutput {
  if (publications.some(ofLaunch)) return "launch";
  const made = [...new Set(publications.flatMap((item) => drafts[draftShape(item)] ?? []))];
  const only = made.length === 1 ? made[0] : "post";
  // Many a video campaign also posts pictures, and its numbers start with whichever comes first.
  return word === "Video" && made.length ? only : outputs[word] ?? only;
}

/** What the campaign's pages are to their owner. What it makes isn't a page for some, so theirs stay pages. */
const pagesOf: Record<CampaignOutput, string> = {
  article: "articles", page: "pages", post: "posts", video: "videos", listing: "listings", email: "emails", ad: "ads", fix: "pages",
  launch: "pages",
};

/**
 * A saved dashboard, its numbers or its plan in the owner's words: an agent writes "Impressions of play pages", where a
 * play is OMA's own word for the campaign's template, and its owner reads "Impressions of your articles". It rewrites the
 * data as text, so a label that is also a key, such as a tooltip's, stays the same everywhere. What is saved doesn't change.
 */
export function inOwnWords<T>(data: T, output: CampaignOutput): T {
  // An app's Google Play page is no such play's.
  const words = JSON.stringify(data)
    ?.replace(/\b(google )?(?:(?:the|this) )?play(?:['’]s)? pages\b/gi, (found: string, google?: string) => google ? found
      : `${/^[A-Z]/.test(found) ? "Your" : "your"} ${pagesOf[output]}`)
    .replace(/\b(google )?(p)lay(?:['’]s)? page\b/gi, (found: string, google: string | undefined, first: string) => google ? found : `${first}age`);
  return words === undefined ? data : JSON.parse(words);
}

/** The stages at which work is out: a publication's, and those of a problem fixed on the site. */
const outStages = new Set(["published", "live", "confirmed"]);

/**
 * When a campaign's numbers start, while nothing it makes is out yet: until then no date range has any. Undefined once
 * something is out. A launch is out on its day: the film and the posts before it bring none of the launch's numbers.
 */
export function numbersStart(output: CampaignOutput, publications: CampaignPublication[], work: CampaignWork): string | undefined {
  const out = publications.some(ofLaunch) ? publications.some(({ kind, status }) => kind === "product-launch" && status === "published")
    : work.sections.some(({ stages }) => stages.some(({ id, count }) => outStages.has(id) && count > 0));
  if (out) return undefined;
  return output === "launch" ? "Numbers start after your launch goes live."
    : `Numbers start after your first ${output} goes ${output === "email" ? "out" : "live"}.`;
}
