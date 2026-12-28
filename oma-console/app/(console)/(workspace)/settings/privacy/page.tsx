/** Settings → Privacy: whether this installation sends anonymous product analytics to OMA, and what that covers. */

import type { Metadata } from "next";
import { Suspense } from "react";

import { SettingsBodySkeleton } from "@/components/shell/page-skeletons";
import { PrivacySettings } from "@/components/settings/privacy-settings";
import { SettingsPage } from "@/components/settings/settings-navigation";
import { requireUser } from "@/lib/auth/dal";
import { readAnalytics } from "@/lib/server/settings/apps-http";

import "@/components/settings/settings-shell.css";
import "@/components/settings/agent-settings.css";
import "../settings.css";
import "./privacy.css";

export const metadata: Metadata = { title: "Privacy Settings" };

async function Privacy() {
  await requireUser();
  return <PrivacySettings setting={await readAnalytics()} />;
}

export default function PrivacySettingsPage() {
  return (
    <SettingsPage current="privacy">
      <Suspense fallback={<SettingsBodySkeleton label="Loading privacy settings…" />}>
        <Privacy />
      </Suspense>
    </SettingsPage>
  );
}
