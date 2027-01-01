/**
 * What a link to one of OMA's own pages says when its only words are its address: "Open the profile kit" for
 * /previews/product-hunt-launch/profile-kit. A link to any other site has no name here, so it keeps showing where it goes.
 * The pages are those of console-links.ts, and the setup pages by their tabs.
 */

import { platformLabels } from "@/lib/publications/publication-labels";
import { movedPage } from "@/lib/settings/moved-pages";
import { sectionOfTab, sections, shownTabs, tabOf } from "@/lib/settings/settings-sections";

/** How a computer names itself: where OMA's Console is when it has no address of its own. */
const thisComputer = new Set(["localhost", "127.0.0.1", "[::1]"]);

const places = new Map([
  ["approvals", "Open Approvals"], ["campaigns", "Open Campaigns"], ["calendar", "Open the calendar"], ["history", "Open History"],
  ["brand", "Open Brand"],
]);

/** A setup page by its tab: "Open Messaging", "Open Updates & backups". Those of Settings all say "Open Settings". */
function setupPage(path: string) {
  const id = tabOf(path);
  if (!id) return;
  const section = sectionOfTab(id);
  const name = section === "settings" ? sections.settings.title : shownTabs(section, false).find((tab) => tab.id === id)?.label;
  return name && `Open ${name}`;
}

/** "product-hunt-profile" → "Product Hunt profile": an asset's name as words, with the platforms in it by their own names. */
function inWords(part: string) {
  let name = part;
  // An agent may have written the address wrong, with a lone "%" in it: that stays as it is.
  try { name = decodeURIComponent(part); } catch { /* keep it */ }
  // An "email" in a name is a thing, not the place a post goes to.
  return Object.entries(platformLabels).filter(([slug]) => slug !== "email")
    .reduce((words, [slug, label]) => words.replace(new RegExp(`(^|-)${slug}(?=-|$)`), `$1${label}`), name).replaceAll("-", " ");
}

/** The name of the page a link opens, when it is one of OMA's own. `origin`: the Console's address, "" when it isn't known. */
export function ownPageName(href: string, origin: string): string | undefined {
  const url = URL.parse(href);
  if (!url || (url.origin !== origin && !thisComputer.has(url.hostname))) return;
  // An earlier address of a setup page leads to today's.
  const path = movedPage(url.pathname)?.split("#")[0] ?? url.pathname;
  const [place, campaign, item] = path.split("/").filter(Boolean);
  const query = url.searchParams;
  if (place === "previews" && item) return `Open the ${inWords(item)}`;
  if (place === "approvals" && (item || query.has("publication") || query.has("task"))) return "Open it in Approvals";
  if (place === "campaigns" && campaign) return item === "drafts" ? "Open the draft" : "Open the campaign";
  if (query.has("chat") && (!place || place === "chat")) return "Open the chat";
  // Another program on this computer may have any other page; at the Console's own address it can only be OMA's.
  return places.get(place) ?? setupPage(path) ?? (url.origin === origin ? "Open this page in OMA" : undefined);
}
