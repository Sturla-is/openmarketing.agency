import { Suspense } from "react";

import { requireUser } from "@/lib/auth/dal";
import { requireAgentSetup } from "@/lib/server/agent/agent-setup";
import { readAppsSelection } from "@/lib/apps/apps-view";
import { AppsManager } from "@/components/apps/apps-manager";
import { readAppUsage } from "@/lib/server/settings/app-usage";
import "@/components/apps/app-domains.css";
import "@/components/apps/apps-manager.css";
import "@/components/settings/settings-shell.css";
import { SettingsSkeleton } from "@/components/shell/page-skeletons";

export const metadata = { title: "Apps" };
// Under (anytime): apps can be installed during onboarding. The keys of the agents come first.

type Props = PageProps<"/connections/apps">;

async function SignedInApps({ searchParams }: Props) {
  const user = await requireUser();
  requireAgentSetup(user.id);
  const selection = readAppsSelection(await searchParams);
  // Not waited for: reading every campaign's tools can take seconds, and the apps themselves don't need it.
  return <AppsManager selection={selection} usage={readAppUsage()} />;
}

export default function AppsPage(props: Props) {
  return (
    <Suspense fallback={<SettingsSkeleton current="apps" />}>
      <SignedInApps {...props} />
    </Suspense>
  );
}
