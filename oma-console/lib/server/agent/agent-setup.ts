/** Tracks whether this account has finished the initial model sync for both built-in agents. */

import "server-only";
import { redirect } from "next/navigation";
import { getDb } from "@/lib/db";
import { isDesktop } from "../shared/desktop";
import { workspaceConfigured } from "./agent-workspace";

/** Never in the desktop app: it brings its own keys, so the first thing it asks for is the website. */
export function needsAgentSetup(userId: string) {
  return !isDesktop() && workspaceConfigured()
    && getDb().prepare("SELECT agent_setup_complete FROM users WHERE id = ?").get(userId)?.agent_setup_complete !== 1;
}

export function requireAgentSetup(userId: string) {
  if (needsAgentSetup(userId)) redirect("/agent-setup");
}

export function completeAgentSetup(userId: string) {
  getDb().prepare("UPDATE users SET agent_setup_complete = 1 WHERE id = ?").run(userId);
}
