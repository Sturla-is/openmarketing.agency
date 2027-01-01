/** The sidebar's destinations, and the one a page belongs to. The shell draws them with their icons. */

import { sectionOf } from "@/lib/settings/settings-sections";

export type RailId = "home" | "campaigns" | "approvals" | "calendar" | "brand" | "connections" | "server" | "settings";
export type RailDestination = { id: RailId; href: string; label: string };

/** The sidebar's groups, each under its title while the sidebar is open: what wins customers, then what sets OMA up. */
export const railGroups: { title: string; items: RailDestination[] }[] = [
  {
    title: "Win customers",
    items: [
      // Chat is the workspace chat's own page.
      { id: "home", href: "/home", label: "Chat" },
      { id: "campaigns", href: "/campaigns", label: "Campaigns" },
      { id: "approvals", href: "/approvals", label: "Approvals" },
      { id: "calendar", href: "/calendar", label: "Calendar" },
      { id: "brand", href: "/brand", label: "Brand" },
    ],
  },
  // What OMA is connected to, the server it runs on, and how it behaves. Each opens on its first page, the others are
  // its tabs (lib/settings/settings-sections.ts). The desktop app has no server to look after.
  {
    title: "Set up",
    items: [
      { id: "connections", href: "/connections/messaging", label: "Connections" },
      { id: "server", href: "/server/hosting", label: "Server" },
      { id: "settings", href: "/settings/agents", label: "Settings" },
    ],
  },
];

const destinations = railGroups.flatMap(({ items }) => items);
const destination = (id: RailId) => destinations.find((item) => item.id === id);

/**
 * The sidebar item a path belongs to. A campaign's own pages, the assets it made and its agents belong to Campaigns;
 * the brand's and the playbook's records belong to Brand; a tab of Connections, Server or Settings to that section.
 */
export function railDestinationOf(pathname: string) {
  if (/^\/workspace\/(?:brands|playbooks)\//.test(pathname)) return destination("brand");
  const section = sectionOf(pathname);
  if (section) return destination(section);
  if (pathname.startsWith("/campaigns/") || pathname.startsWith("/workspace/") || pathname.startsWith("/previews/")) return destination("campaigns");
  return destinations.find(({ href }) => pathname === href || pathname.startsWith(`${href}/`));
}

/** Whether the person left the sidebar open. A cookie, so the server draws the sidebar the way they left it. */
export const railOpenCookie = "oma-sidebar-open";

/** The `document.cookie` value that saves the choice for a year, or clears it. */
export function railOpenCookieValue(open: boolean) {
  return `${railOpenCookie}=${open ? "1" : ""}; Path=/; Max-Age=${open ? 31_536_000 : 0}; SameSite=Lax`;
}
