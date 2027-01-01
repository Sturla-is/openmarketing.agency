/** The icon of Connections, Server or Settings, in the sidebar and beside the section's title. */

import { Plug, Server } from "lucide-react";

import { OmaIcon } from "@/components/shared/oma-icons";
import type { SectionId } from "@/lib/settings/settings-sections";

export function SectionIcon({ id }: { id: SectionId }) {
  if (id === "connections") return <Plug size={22} strokeWidth={1.5} aria-hidden="true" />;
  if (id === "server") return <Server size={22} strokeWidth={1.5} aria-hidden="true" />;
  return <OmaIcon name="railSettings" />;
}
