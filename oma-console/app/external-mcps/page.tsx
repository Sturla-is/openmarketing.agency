import { Suspense } from "react";
import { ConsoleShell } from "@/components/shell/console-shell";
import { ExternalMcpManager } from "@/components/apps/external-mcp-manager";
import { saveCampaignIntegrationConnectionAction } from "@/app/actions/workspace";
import { requireUser } from "@/lib/auth/dal";
import { requireAgentSetup } from "@/lib/server/agent/agent-setup";
import { externalMcpSetup } from "@/lib/server/settings/external-mcp-setup";
import { isDesktop } from "@/lib/server/shared/desktop";
import "@/components/settings/settings-shell.css";
import { SettingsSkeleton } from "@/components/shell/page-skeletons";

export const metadata = { title: "External MCPs" };
export const instant = false;

/** `?campaign=…&tool=…` connects that campaign tool to its provider's own server; the address comes from OMA's catalog. */
type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

async function SignedInExternalMcps({ searchParams }: Props) {
  const user = await requireUser();
  requireAgentSetup(user.id);
  const { setup, problem } = await externalMcpSetup(await searchParams);
  return <ConsoleShell email={user.email} desktop={isDesktop()}>
    <ExternalMcpManager key={setup ? `${setup.campaign.id}/${setup.tool.id}` : ""} setup={setup} setupProblem={problem}
      connect={saveCampaignIntegrationConnectionAction} />
  </ConsoleShell>;
}

export default function ExternalMcpsPage(props: Props) {
  return <Suspense fallback={<ConsoleShell desktop={isDesktop()}><SettingsSkeleton current="mcps" label="Loading External MCPs…" /></ConsoleShell>}><SignedInExternalMcps {...props} /></Suspense>;
}
