/** Tracks whether this account has finished the initial model sync for both built-in agents. */

import "server-only";
import { redirect } from "next/navigation";
import { getDb } from "@/lib/db";
import { needsAgentSetup } from "./needs-agent-setup";

export { needsAgentSetup };

export function requireAgentSetup(userId: string) {
  if (needsAgentSetup(userId)) redirect("/agent-setup");
}

/** A key that worked at setup can stop working before onboarding starts, and only the setup screen can change it then. */
export function reopenAgentSetup(userId: string) {
  getDb().prepare("UPDATE users SET agent_setup_complete = 0 WHERE id = ?").run(userId);
}

export function completeAgentSetup(userId: string) {
  getDb().prepare("UPDATE users SET agent_setup_complete = 1 WHERE id = ?").run(userId);
}
