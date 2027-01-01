/**
 * The brand's pages elsewhere that OMA has no address for, and the one sentence Overview and Links both say about them:
 * it looked and found none, or nobody has looked yet.
 */

import { platformName } from "@/lib/onboarding/onboarding-findings";
import type { SavedBrand } from "@/lib/server/agent/agent-workspace";

export type BrandPage = NonNullable<SavedBrand["channels"]>[number];

/** The brand's own website and what stands on it, which already read as what they are: "your blog". */
const ownSite = /^(?:website|blog|newsletter|public documentation)$/i;

/**
 * Pages (or listings) by what the owner can do about them. Research notes every page it set out to look for, so one left
 * "not checked" beside others it did look for is one it couldn't get into, such as a profile behind a sign-in: there is no
 * address either way. The website doesn't tell, since the owner gave its address before any research.
 */
export function sortPages(pages: BrandPage[]) {
  const looked = pages.some(({ label, status }) => status !== "not_checked" && !/^website$/i.test(label));
  const without = pages.filter(({ status, url }) => status === "not_found" || (status === "not_checked" && !url));
  return {
    verified: pages.filter(({ status }) => status === "verified"),
    /** An address was saved, and nothing says yet that it is the brand's. */
    unconfirmed: pages.filter(({ status, url }) => status === "not_checked" && url),
    missing: without.filter(({ status }) => looked || status === "not_found"),
    waiting: without.filter(({ status }) => !looked && status === "not_checked"),
  };
}

function named(pages: BrandPage[]) {
  if (pages.length !== 1) return `${pages.length} pages`;
  const [{ label }] = pages;
  return "your " + (ownSite.test(label) ? label.toLowerCase() : `${platformName(label)} page`);
}

export const missingWords = (pages: BrandPage[]) => `We couldn’t find ${named(pages)}`;
export const waitingWords = (pages: BrandPage[]) => `We haven’t looked for ${named(pages)} yet`;
