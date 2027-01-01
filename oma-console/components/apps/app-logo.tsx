/** An app's logo on a white tile. An app the design system has no picture of gets a dashed square. */

import { logos } from "@/components/design-system";
import type { LocalApp } from "@/lib/apps/apps";

export function AppLogo({ app }: { app: Pick<LocalApp, "app_id" | "name"> }) {
  const logo = logos[app.app_id]?.src;
  return <span className="app-icon" aria-hidden="true">
    {/* App logos are small images from the design system. */}
    {/* eslint-disable-next-line @next/next/no-img-element */}
    {logo ? <img src={logo} alt="" /> : <svg width="24" height="24" viewBox="0 0 24 24"><rect x="2" y="2" width="20" height="20" rx="5" fill="none"
      stroke="#C9C2B7" strokeWidth="2" strokeDasharray="3 3" /></svg>}
  </span>;
}
