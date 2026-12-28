/** Hosts the signed-in workspace’s shared settings for its two built-in agents. */

import type { Metadata } from "next";
import { Suspense } from "react";

import { SandboxSettings } from "@/components/sandbox-settings";
import { SettingsPage } from "@/components/settings-navigation";
import { StandaloneModelSettings } from "@/components/standalone-model-settings";
import { requireUser } from "@/lib/dal";
import { loadPageWorkspace } from "@/lib/server/page-workspace";
import { readMaintenance } from "@/lib/server/apps-http";
import { hostSuppliesKeys } from "@/lib/server/host-keys";
import { readSandbox } from "@/lib/server/sandbox";

import "@/components/settings-shell.css";
import "@/components/agent-settings.css";
import { SettingsBodySkeleton } from "@/components/page-skeletons";
import "./settings.css";
import "./sandbox.css";

export const metadata: Metadata = { title: "Settings" };

async function AgentSettings() {
  await requireUser();
  const [{ records, error }, maintenance, sandbox] = await Promise.all([loadPageWorkspace(), readMaintenance(), readSandbox()]);
  if (!records?.standaloneModels) {
    return <p className="ds-warn" role={error ? "alert" : "status"}>
      {error ?? "Start the full Open Marketing Agency stack to configure the default and maintenance agents."}
    </p>;
  }
  return <>
    <StandaloneModelSettings models={records.standaloneModels} maintenance={maintenance?.enabled ?? null} hostKeys={hostSuppliesKeys()} />
    <SandboxSettings status={sandbox} />
  </>;
}

export default function AgentSettingsPage() {
  return (
    <SettingsPage current="agents">
      <Suspense fallback={<SettingsBodySkeleton label="Loading agent settings…" />}>
        <AgentSettings />
      </Suspense>
    </SettingsPage>
  );
}
