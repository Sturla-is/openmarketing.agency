/**
 * The apps the owner said yes to: OMA installs them one after another right after they answered, and says when each is
 * ready. The page can be closed meanwhile, as the host goes on by itself. oma-agent connects them to the campaign.
 */

"use client";

import { useEffect, useEffectEvent, useState } from "react";

import { Cushion } from "@/components/design-system";
import { appsClient, appsError } from "@/lib/apps/apps-client";
import { installApp, installState, type InstallState } from "@/lib/apps/install-app";
import { applyBrandAfterInstall } from "@/lib/apps/use-app-operation";

const names: Record<string, string> = { wordpress: "WordPress", umami: "Umami" };
type Progress = { state: InstallState; problem?: string };

export function AppInstalls({ apps, start }: {
  apps: string[];
  /** The owner has just said yes, so the install starts without another press. */
  start: boolean;
}) {
  const [progress, setProgress] = useState<Record<string, Progress>>({});
  const [asked, setAsked] = useState(0);
  const wanted = apps.join(" ");
  const go = start || asked > 0;
  const show = (app: string, next: Progress) => setProgress((all) => ({ ...all, [app]: next }));

  const work = useEffectEvent(async (signal: AbortSignal) => {
    for (const app of apps) {
      try {
        const before = installState(await appsClient.inventory(signal), app);
        if (signal.aborted) return;
        const install = go && before === "missing";
        show(app, { state: install ? "installing" : before });
        if (!install) continue;
        const state = await installApp(app, signal);
        if (signal.aborted) return;
        show(app, { state });
        if (app === "wordpress" && state === "installed") await applyBrandAfterInstall(() => {});
      } catch (error) {
        if (signal.aborted) return;
        show(app, { state: "failed", problem: error instanceof Error ? appsError(error, error.message) : undefined });
      }
    }
  });
  useEffect(() => {
    const controller = new AbortController();
    // A moment later, so a page that is drawn twice asks the host once.
    const timer = setTimeout(() => void work(controller.signal), 50);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [wanted, go, asked]);

  // One that comes up by itself, such as after the page was opened again, is looked at until it runs.
  const coming = !go && Object.values(progress).some(({ state }) => state === "installing");
  useEffect(() => {
    if (!coming) return;
    const controller = new AbortController();
    const timer = setInterval(() => void work(controller.signal), 4000);
    return () => { clearInterval(timer); controller.abort(); };
  }, [coming]);

  return (
    <ul className="fc-installs">
      {apps.map((app) => {
        const { state, problem } = progress[app] ?? { state: "waiting" };
        const name = names[app] ?? app;
        return (
          <li key={app} role="status" data-state={state}>
            {state === "installing" && <span className="ds-ring" aria-hidden="true" />}
            <span>{state === "waiting" ? `${name} is next.`
              : state === "installing" ? `Installing ${name}. You can go on meanwhile.`
              : state === "installed" ? `${name} is installed. I’ll connect it to this campaign.`
              : state === "stopped" ? `${name} is installed but isn’t running. Start it in Apps.`
              : state === "missing" ? `${name} isn’t installed yet.`
              : `${name} couldn’t be installed. ${problem ?? ""} You can go on without it.`}</span>
            {(state === "missing" || state === "failed") && (
              <Cushion type="button" size="xs" onClick={() => setAsked((count) => count + 1)}>{state === "failed" ? "Try again" : `Install ${name}`}</Cushion>
            )}
          </li>
        );
      })}
    </ul>
  );
}
