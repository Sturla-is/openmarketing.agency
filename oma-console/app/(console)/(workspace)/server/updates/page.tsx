/** Server → Updates & backups: the installed OMA version, the update to a newer one, and the copies of OMA's data to go back to. */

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
import "../../settings/settings.css";
import "./updates.css";
import "./backups.css";

export const metadata: Metadata = { title: "Updates & Backups" };

async function UpdatesAndBackups() {
  await requireUser();
  const [updates, backups] = await Promise.all([readUpdates(), readBackups()]);
  // The release this Console was built for. It has none when it runs from a source checkout.
  const release = process.env.OMA_VERSION?.trim();
  return <>
    <UpdateSettings {...updates} release={release} />
    <BackupSettings {...backups} release={release} />
  </>;
}

export default function UpdatesPage() {
  return (
    <SettingsPage current="updates">
      <Suspense fallback={<SettingsBodySkeleton tab="updates" />}>
        <UpdatesAndBackups />
      </Suspense>
    </SettingsPage>
  );
}
