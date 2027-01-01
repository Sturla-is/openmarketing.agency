import { Suspense } from "react";

import { requireUser } from "@/lib/auth/dal";
import { requireAgentSetup } from "@/lib/server/agent/agent-setup";
import { readAppsSelection } from "@/lib/apps/apps-view";
import { AppsManager } from "@/components/apps/apps-manager";
import { appUsage } from "@/lib/apps/apps-view";
import { loadAgentWorkspace } from "@/lib/server/agent/agent-workspace";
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
  const [selection, { records }] = await Promise.all([searchParams.then(readAppsSelection), loadAgentWorkspace()]);
  return <AppsManager selection={selection} usage={records && appUsage(records.campaigns)} />;
}

export default function AppsPage(props: Props) {
  return (
    <Suspense fallback={<SettingsSkeleton current="apps" />}>
      <SignedInApps {...props} />
    </Suspense>
  );
}
