import { Suspense } from "react";

import { ConsoleShell } from "@/components/shell/console-shell";
import { requireUser } from "@/lib/auth/dal";
import { readAppsSelection } from "@/lib/apps/apps-view";
import { AppsManager } from "@/components/apps/apps-manager";
import { appUsage } from "@/lib/apps/apps-view";
import { loadAgentWorkspace } from "@/lib/server/agent/agent-workspace";
import "@/components/apps/app-domains.css";
import "@/components/apps/apps-manager.css";
import "@/components/settings/settings-shell.css";
import { SettingsSkeleton } from "@/components/shell/page-skeletons";

export const metadata = { title: "Apps" };
// This route deliberately does not use the campaign workspace / agent-setup layout.
export const instant = false;

type Props = PageProps<"/apps">;

async function SignedInApps({ searchParams }: Props) {
  const user = await requireUser();
  const [selection, { records }] = await Promise.all([searchParams.then(readAppsSelection), loadAgentWorkspace()]);
  return <ConsoleShell email={user.email}><AppsManager selection={selection} usage={records && appUsage(records.campaigns)} /></ConsoleShell>;
}

export default function AppsPage(props: Props) {
  return (
    <Suspense fallback={<ConsoleShell><SettingsSkeleton current="apps" label="Loading Apps…" /></ConsoleShell>}>
      <SignedInApps {...props} />
    </Suspense>
  );
}
