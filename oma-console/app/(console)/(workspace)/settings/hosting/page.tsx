import type { Metadata } from "next";

import { HostingSettings } from "@/components/settings/hosting-settings";
import { SettingsPage } from "@/components/settings/settings-navigation";

import "@/components/settings/settings-shell.css";
import "../settings.css";

export const metadata: Metadata = { title: "Hosting Settings" };

export default function HostingSettingsPage() {
  return (
    <SettingsPage current="hosting">
      <HostingSettings />
    </SettingsPage>
  );
}
