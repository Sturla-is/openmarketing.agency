/**
 * A publishing platform as the console shows it: its name ("LinkedIn", "Product Hunt") and its small picture, as the
 * calendar's cards and the Campaigns page's channel rows draw them.
 */

import { logos } from "@/components/design-system/art";
import type { CalendarPublication } from "@/lib/server/publications/agent-publications";

const platformNames: Record<string, string> = {
  x: "X", twitter: "X", linkedin: "LinkedIn", discord: "Discord", facebook: "Facebook", instagram: "Instagram", github: "GitHub",
  reddit: "Reddit", slack: "Slack", email: "Email", wordpress: "WordPress", ghost: "Ghost", listmonk: "Listmonk",
  "product-hunt": "Product Hunt", tiktok: "TikTok", youtube: "YouTube", webflow: "Webflow", threads: "Threads", bluesky: "Bluesky",
};
export const platformName = (platform: string) =>
  platformNames[platform] ?? (platform ? platform.replaceAll("-", " ") : "No destination");

/**
 * The networks a campaign's posts and replies went to that its card doesn't already show as one of its tools. Each
 * once, X under one name. A directory listing, a launch, a pull request or a profile update goes to a site, not a
 * channel the campaign keeps posting on, so a campaign of fifty listings shows no fifty tiles.
 */
export function campaignChannels(tools: string[], published: Pick<CalendarPublication, "platform" | "kind">[]) {
  const key = (platform: string) => platform.toLowerCase() === "twitter" ? "x" : platform.toLowerCase();
  const own = new Set(tools.map(key));
  const posted = published.filter(({ platform, kind }) => platform && (kind === "post" || kind === "reply")).map(({ platform }) => key(platform));
  return [...new Set(posted)].filter((platform) => !own.has(platform));
}

/** The platforms the calendar's design drew a tile for. Every other one shows its logo. */
const tiles: Record<string, string> = {
  x: "x", twitter: "x", linkedin: "linkedin", instagram: "instagram", tiktok: "tiktok", email: "email", listmonk: "email",
};
const tileFile = (name: string) => `/design-system/calendar/${name}.svg`;
/** A page or a listing on a site without a logo here, such as a directory. */
export const webTile = tileFile("web");
/** The platform's picture: its tile, else its logo, as Approvals shows it. A pull request shows the docs tile. */
export function platformTile({ platform, kind }: Pick<CalendarPublication, "platform" | "kind">) {
  const key = platform.toLowerCase();
  const tile = tiles[key] ?? (kind === "pull-request" ? "docs" : undefined);
  return tile ? tileFile(tile) : logos[key]?.src ?? webTile;
}
