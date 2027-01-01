/**
 * The three sections under "Set up", each a page top with its tabs: Connections (what OMA is connected to), Server (is
 * it running well) and Settings (how it behaves). Every tab keeps its own address.
 */

export const sections = {
  connections: {
    title: "Connections",
    about: "Where you message OMA, the tools and apps it can use, and the AI clients that can use it.",
    desktop: "Where you message OMA, the tools it can use, and the AI clients that can use it.",
    tabs: [
      { id: "messaging", href: "/channels", label: "Messaging" },
      { id: "external-mcp", href: "/external-mcps", label: "External MCP" },
      { id: "apps", href: "/apps", label: "Apps" },
      { id: "clients", href: "/settings/mcp", label: "AI clients" },
    ],
  },
  server: {
    title: "Server",
    about: "How people reach OMA, its version and backups, and what went wrong on the server.",
    tabs: [
      { id: "hosting", href: "/settings/hosting", label: "Hosting" },
      { id: "updates", href: "/settings/updates", label: "Updates & backups" },
      { id: "incidents", href: "/incidents", label: "Incidents" },
    ],
  },
  settings: {
    title: "Settings",
    about: "The models and tools your agents use, and what OMA may count.",
    tabs: [
      { id: "agents", href: "/settings", label: "Agents" },
      { id: "privacy", href: "/settings/privacy", label: "Privacy" },
    ],
  },
} as const satisfies Record<string, { title: string; about: string; desktop?: string; tabs: readonly { id: string; href: string; label: string }[] }>;

export type SectionId = keyof typeof sections;
export type SettingsTab = (typeof sections)[SectionId]["tabs"][number]["id"];

const tabs = (Object.keys(sections) as SectionId[]).flatMap((section) => sections[section].tabs.map((tab) => ({ ...tab, section })));

/** What needs a server, which the desktop app doesn't have. */
const serverTabs = new Set<SettingsTab>(["apps", "hosting", "updates", "incidents"]);

export const sectionOfTab = (id: SettingsTab): SectionId => tabs.find((tab) => tab.id === id)!.section;

export const shownTabs = (section: SectionId, desktop: boolean) =>
  tabs.filter((tab) => tab.section === section && !(desktop && serverTabs.has(tab.id)));

/** The tab a path opens. /settings is only Agents' own address, so the longest tab address wins. */
export function tabOf(pathname: string): SettingsTab | undefined {
  // Addresses from before that only lead on to a tab.
  if (pathname === "/api-keys") return "clients";
  if (pathname === "/settings/console") return "hosting";
  return tabs.filter(({ href }) => pathname === href || pathname.startsWith(`${href}/`))
    .sort((a, b) => b.href.length - a.href.length)[0]?.id;
}

/** The section a path belongs to. */
export function sectionOf(pathname: string): SectionId | undefined {
  const tab = tabOf(pathname);
  return tab && sectionOfTab(tab);
}
