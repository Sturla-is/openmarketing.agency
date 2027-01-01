/**
 * Whether this account still has to choose the model and its keys: the one check behind the Console's redirect and the MCP
 * tools. It has no `server-only` marker, because tests and scripts list the tools outside the React server runtime.
 */

import { getDb } from "@/lib/db";
import { workspaceConfigured } from "./agent-workspace";

/** In the desktop app too, unless it brought keys of its own: those finish the setup before its window opens. */
export function needsAgentSetup(userId: string) {
  return workspaceConfigured()
    && getDb().prepare("SELECT agent_setup_complete FROM users WHERE id = ?").get(userId)?.agent_setup_complete !== 1;
}
