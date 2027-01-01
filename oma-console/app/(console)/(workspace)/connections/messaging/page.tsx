/** Hosts the signed-in console's messaging connections. */

import type { Metadata } from "next";
import { Suspense } from "react";

import { ChannelsSettings } from "@/components/channels/channels-settings";
import { SettingsSkeleton } from "@/components/shell/page-skeletons";
import { requireUser } from "@/lib/auth/dal";
import { channelSettingsError, loadChannelSettings } from "@/lib/server/settings/channels";

import "@/components/settings/settings-shell.css";

export const metadata: Metadata = { title: "Messaging" };

async function ChannelSettingsContent() {
  await requireUser();
  const props = await loadChannelSettings().then(
    (initial) => ({ initial }),
    (error: unknown) => ({ initialError: channelSettingsError(error).message }),
  );
  return <ChannelsSettings {...props} />;
}

/** Connections → Messaging, which the rail's Connections opens. */
export default function ChannelsPage() {
  return (
    <Suspense fallback={<SettingsSkeleton current="messaging" />}>
      <ChannelSettingsContent />
    </Suspense>
  );
}
