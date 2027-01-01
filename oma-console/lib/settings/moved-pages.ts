/**
 * The setup pages' earlier addresses, and the addresses that only name a section. Each leads to the tab it means, so
 * bookmarks and links already sent in chats keep working.
 */

const moved: Record<string, string> = {
  "/connections": "/connections/messaging",
  "/channels": "/connections/messaging",
  "/settings/channels": "/connections/messaging",
  "/external-mcps": "/connections/external-mcp",
  "/apps": "/connections/apps",
  "/settings/mcp": "/connections/ai-clients",
  "/api-keys": "/connections/ai-clients#api-keys",
  "/server": "/server/hosting",
  "/settings/hosting": "/server/hosting",
  "/settings/console": "/server/hosting",
  "/settings/updates": "/server/updates",
  // Backups joined Updates on one page.
  "/settings/backups": "/server/updates",
  "/incidents": "/server/incidents",
  "/settings": "/settings/agents",
  // The Passwords page is gone; the sign-ins OMA made are shown with their listing in Approvals.
  "/settings/passwords": "/approvals",
};

/** Where an earlier address leads now, with its query. */
export function movedPage(pathname: string, search = ""): string | undefined {
  if (!Object.hasOwn(moved, pathname)) return;
  const [path, hash] = moved[pathname].split("#");
  return path + search + (hash ? `#${hash}` : "");
}
