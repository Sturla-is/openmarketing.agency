/** Settings → Updates & backups: the installed OMA version, the update to a newer one, and the copies of OMA's data to go back to. */

import type { Metadata } from "next";
import { Suspense } from "react";

import { BackupSettings } from "@/components/settings/backup-settings";
import { SettingsBodySkeleton } from "@/components/shell/page-skeletons";
import { SettingsPage } from "@/components/settings/settings-navigation";
import { UpdateSettings } from "@/components/settings/update-settings";
import { requireUser } from "@/lib/auth/dal";
import { readBackups, readUpdates } from "@/lib/server/settings/apps-http";

import "@/components/settings/settings-shell.css";
import "@/components/settings/agent-settings.css";
import "../settings.css";
import "./updates.css";
import "./backups.css";

export const metadata: Metadata = { title: "Updates & Backups" };

async function UpdatesAndBackups() {
  await requireUser();
  const [updates, backups] = await Promise.all([readUpdates(), readBackups()]);
  return <>
    <UpdateSettings initial={updates} />
    <BackupSettings initial={backups} />
  </>;
}

export default function UpdatesPage() {
  return (
    <SettingsPage current="updates">
      <Suspense fallback={<SettingsBodySkeleton label="Loading updates and backups…" />}>
        <UpdatesAndBackups />
      </Suspense>
    </SettingsPage>
  );
}
