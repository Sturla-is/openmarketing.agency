/**
 * Rules the owner can add to a campaign's instructions with one press, in its setup and on its Instructions tab, so the
 * page is never an empty one to fill.
 */

import { campaignWord } from "@/app/onboarding/campaign-look";

const tone = "Keep a friendly, simple tone.";
const pricing = "Never mention pricing.";
const rivals = "Don’t name competitors.";
const facts = "Link a source for every fact.";
const fair = "Be fair when you mention competitors.";

// By the campaign's word (`campaignWord`). None may work against what that kind of campaign does: a comparison names competitors, a directory asks for prices.
const kinds: Record<string, string[]> = {
  SEO: [facts, "Use short paragraphs and clear headings.", tone, fair, pricing],
  AEO: [facts, "Answer the question in the first sentence.", tone, fair, pricing],
  "Tech SEO": ["Don’t change page addresses.", "Don’t change the words on a page.", "Fix the most visited pages first."],
  VS: [facts, fair, "Say where the other product is better.", tone],
  Docs: ["Explain every step for a beginner.", "Test every code example first.", tone, rivals],
  PR: ["Never write to the same person more than twice.", "Keep every message under 100 words.", tone, pricing],
  Social: ["Don’t use hashtags.", "Use at most one emoji per post.", tone, pricing, rivals],
  Launch: ["Never ask for upvotes.", "Reply to every comment politely.", tone, rivals],
  Email: ["Send at most one email a week.", "Keep every email under 150 words.", tone, pricing, rivals],
  Listings: ["Only use free listings.", "Use the same product name everywhere.", "Leave out customer names.", tone],
  Discord: ["Never message members in private.", "Don’t ping everyone.", tone, rivals],
  Ads: ["Ask me before you raise the budget.", "Don’t promise results.", tone, rivals],
  Video: ["Keep videos under 30 seconds.", "Add captions to every video.", tone, pricing, rivals],
};
const others = [tone, pricing, rivals, "Leave out customer names."];

export function starterRules({ name, description }: { name: string; description: string }): string[] {
  return kinds[campaignWord(name, description)] ?? others;
}

const lines = (text: string) => text.split("\n").map((line) => line.trim());
export const hasRule = (text: string, rule: string) => lines(text).includes(rule);

/** Adds the rule as the next line, or takes it out again. What the owner wrote stays as it is. */
export function toggleRule(text: string, rule: string): string {
  if (hasRule(text, rule)) return text.split("\n").filter((line) => line.trim() !== rule).join("\n");
  return text.trim() ? `${text.trimEnd()}\n${rule}` : rule;
}
