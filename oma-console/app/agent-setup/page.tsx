/**
 * Collects the shared provider, model and API key, and the Composio key, before the account opens its agent
 * workspace. Drawn like the onboarding screens it leads into: the bar, a centred heading, the calm sea along the
 * bottom with the boat in its corner, and the form as a column of white cards.
 */

import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { logoutAction } from "@/app/actions/auth";
import { OmaLogo } from "@/components/shared/oma-logo";
import { AgentSetupForm } from "@/components/settings/standalone-model-settings";
import { requireUser } from "@/lib/auth/dal";
import { needsAgentSetup } from "@/lib/server/agent/agent-setup";
import { agentKeysProblem, loadAgentWorkspace, pageModelCatalog } from "@/lib/server/agent/agent-workspace";
import { plain } from "@/lib/server/desktop/plain";
import { isProjectSetupComplete, readProjectSetup } from "@/lib/server/onboarding/project-setup";
import { isDesktop } from "@/lib/server/shared/desktop";

import { CalmSea } from "../onboarding/calm-sea";
import "../onboarding/flow.css";
import "./agent-setup.css";

export const metadata: Metadata = { title: "Set up your agents" };

type Search = Promise<{ keys?: string | string[] }>;

async function AgentSetup({ searchParams }: { searchParams: Search }) {
  const user = await requireUser();
  if (!needsAgentSetup(user.id)) {
    redirect(isProjectSetupComplete(readProjectSetup(user.id)) ? "/home" : "/onboarding");
  }
  const [{ records, error }, known] = await Promise.all([loadAgentWorkspace(), pageModelCatalog()]);
  if (!records?.standaloneModels) {
    return (
      <p className="ds-warn" data-tone="bad" role="alert">{error ?? plain("Both agents must be available. Check that oma-agent is running and reload this page.")}</p>
    );
  }
  // Onboarding sent the owner back here: it didn't start, because a key they saved doesn't work any more.
  const problem = (await searchParams).keys === "refused" ? await agentKeysProblem() : undefined;
  return <>
    {problem && <p className="ds-warn" data-tone="bad" role="alert">{problem}</p>}
    <AgentSetupForm models={records.standaloneModels} desktop={isDesktop()} known={known} />
  </>;
}

export default function AgentSetupPage({ searchParams }: { searchParams: Search }) {
  return (
    <div className="setup-entry">
      <CalmSea />
      <header className="flow-bar">
        <Link href="/campaigns" className="flow-bar-brand" aria-label="OMA home">
          <OmaLogo />
        </Link>
        <span aria-hidden="true" />
        {/* The app signs its owner in by itself, so there is nothing to sign out of. */}
        {isDesktop() ? <span aria-hidden="true" /> : <form action={logoutAction} className="flow-bar-out">
          <button type="submit" className="flow-bar-link">Sign out</button>
        </form>}
      </header>
      <main id="main-content" tabIndex={-1} className="setup-main">
        <header className="setup-head ds-rise">
          <h1>Set up your agents</h1>
          <p>Choose the model your agents think with, and connect Composio so they can reach your apps.</p>
        </header>
        <Suspense fallback={<div className="setup-skeleton ds-skeleton" role="status" aria-label="Loading agent settings" />}>
          <AgentSetup searchParams={searchParams} />
        </Suspense>
      </main>
    </div>
  );
}
