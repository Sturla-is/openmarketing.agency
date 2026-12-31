/**
 * What desktop mode hides because it needs a server: hosted apps, OMA's web address, updates, backups, the host's
 * incidents, and the switch that would turn the sandbox off.
 */

import { isDesktop } from "../shared/desktop";

const pages = ["/apps", "/incidents", "/settings/hosting", "/settings/console", "/settings/updates", "/settings/backups"];
const apis = ["/api/apps", "/api/incidents", "/api/settings/hosting", "/api/settings/console-domain", "/api/settings/updates",
  "/api/settings/backups", "/api/settings/sandbox"];

/** Whether desktop mode hides an address, and which kind it is: a page then opens Settings, and an API route is not there. */
export function hiddenOnDesktop(pathname: string): "page" | "api" | undefined {
  if (!isDesktop()) return;
  const at = (path: string) => pathname === path || pathname.startsWith(`${path}/`);
  return pages.some(at) ? "page" : apis.some(at) ? "api" : undefined;
}
