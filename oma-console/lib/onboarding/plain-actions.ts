/** Says what the research workers do in plain sentences, for the bubbles beside the plan. */

import type { ResearchActivity } from "./onboarding-progress";

const siteNames: Record<string, string> = {
  "producthunt.com": "Product Hunt", "linkedin.com": "LinkedIn", "x.com": "X", "twitter.com": "X", "youtube.com": "YouTube",
  "instagram.com": "Instagram", "facebook.com": "Facebook", "tiktok.com": "TikTok", "threads.net": "Threads", "threads.com": "Threads",
  "bsky.app": "Bluesky", "pinterest.com": "Pinterest", "reddit.com": "Reddit", "github.com": "GitHub", "g2.com": "G2",
  "capterra.com": "Capterra", "crunchbase.com": "Crunchbase", "wikipedia.org": "Wikipedia", "news.ycombinator.com": "Hacker News",
  "google.com": "Google", "bing.com": "Bing", "search.brave.com": "Brave Search", "perplexity.ai": "Perplexity",
};
/** Pages of the owner's own site that have a name of their own, by a word of their address. */
const ownPages: [RegExp, string][] = [
  [/\b(docs?|help|support|faq)\b/, "Reading your help pages"], [/\bpricing\b/, "Reading your pricing page"],
  [/\b(blog|articles|posts)\b/, "Reading your blog"], [/\babout\b/, "Reading your about page"],
];
/** What a step's card writes. */
const writing: Record<string, string> = {
  "brand-core": "Writing your brand profile", market: "Writing up your market", "search-foundation": "Writing up your search presence",
  "creatives-own": "Writing up your posts", playbook: "Writing your playbook",
};
/** A search is a string of keywords, the subject first: dates and figures go, and what fits a short bubble stays. */
const longestSearch = 28;
const detail = /\d|…|^(january|february|march|april|may|june|july|august|september|october|november|december)$/i;

function subjectOf(search: string) {
  const words = search.split(/\s+/).filter((word) => word && !detail.test(word));
  let subject = words.shift() ?? "";
  for (const word of words) {
    if (subject.length + word.length >= longestSearch) break;
    subject += ` ${word}`;
  }
  return subject;
}

function plainPage(address: string, site: string) {
  const host = address.split("/")[0].toLowerCase();
  if (host === site || host.endsWith(`.${site}`)) {
    const rest = `${host.slice(0, -site.length)} ${address.slice(host.length)}`.toLowerCase();
    return ownPages.find(([word]) => word.test(rest))?.[1] ?? "Reading your website";
  }
  const known = Object.keys(siteNames).find((name) => host === name || host.endsWith(`.${name}`));
  return known ? `Looking at ${siteNames[known]}` : `Reading ${host}`;
}

function plainAction({ card, kind, text }: ResearchActivity["items"][number], site: string) {
  if (kind === "page") return plainPage(text.replace(/^(Opened|Read|Checked) /, ""), site);
  if (kind === "search") {
    const subject = subjectOf(text.replace(/^Searched for /, "").replace(/^“|”$/g, ""));
    return subject ? `Looking up ${subject}` : "Searching the web";
  }
  if (kind === "file") return writing[card] ?? "Writing up what I found";
  return text;
}

/** The newest `count` things OMA did, oldest first. What reads the same is said once, where it came last. */
export function plainActions(activity: ResearchActivity | undefined, site: string, count: number): string[] {
  const said = new Set<string>();
  for (const item of [...activity?.items ?? []].reverse()) {
    if (said.size === count) break;
    said.add(plainAction(item, site.toLowerCase()));
  }
  return [...said].reverse();
}
