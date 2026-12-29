import { Suspense } from "react";
import { ConsoleShell } from "@/components/shell/console-shell";
import { ExternalMcpManager } from "@/components/apps/external-mcp-manager";
import { requireUser } from "@/lib/auth/dal";
import "@/components/settings/settings-shell.css";
import { SettingsSkeleton } from "@/components/shell/page-skeletons";

export const metadata = { title: "External MCPs" };
export const instant = false;

async function SignedInExternalMcps() {
  const user = await requireUser();
  return <ConsoleShell email={user.email}><ExternalMcpManager /></ConsoleShell>;
}

export default function ExternalMcpsPage() {
  return <Suspense fallback={<ConsoleShell><SettingsSkeleton current="mcps" label="Loading External MCPs…" /></ConsoleShell>}><SignedInExternalMcps /></Suspense>;
}
