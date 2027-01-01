/** Connections → AI clients & keys: connect MCP clients to every Console feature, and the API keys they use. */

import type { Metadata } from "next";

import { AiClientSettings } from "@/components/settings/mcp-key-settings";
import { SettingsPage } from "@/components/settings/settings-navigation";
import { requireUser } from "@/lib/auth/dal";

import "@/components/settings/settings-shell.css";
import "../../settings/settings.css";
import "./mcp.css";

export const metadata: Metadata = { title: "AI clients & keys" };

export default async function McpSettingsPage() {
  await requireUser();
  return (
    <SettingsPage current="clients">
      <AiClientSettings />
    </SettingsPage>
  );
}
