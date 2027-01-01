/**
 * Which campaigns use an app, wherever Connections → Apps says it. Reading every campaign's tools can take seconds, so the
 * page shows first and each of these follows by itself. What OMA couldn't read, it never calls unused.
 */

"use client";

import { Fragment, Suspense, use } from "react";
import Link from "next/link";

import type { LocalApp } from "@/lib/apps/apps";
import { campaignsNeeding, campaignsUsing, nameList, type AppCampaign, type AppUsage } from "@/lib/apps/apps-view";
import { campaignToolsPath } from "@/lib/shared/console-links";
import { AppLogo } from "./app-logo";

/** As the page reads it, and still on its way. */
type Usage = Promise<AppUsage | undefined>;

/** One or two campaigns by name. More are counted, with their names on hover, on keyboard focus and on a tap. */
function Campaigns({ campaigns }: { campaigns: AppCampaign[] }) {
  const names = nameList(campaigns);
  if (campaigns.length < 3) return names;
  return <span className="app-campaigns" tabIndex={0} data-names={names}>{campaigns.length} campaigns<span className="sr-only">: {names}</span></span>;
}

/** Under an installed app's name: "Used by SEO Blog Engine". */
export function UsedBy({ app, usage }: { app: LocalApp; usage: Usage }) {
  return <Suspense fallback="Checking who uses it…"><Used app={app} usage={usage} /></Suspense>;
}

function Used({ app, usage }: { app: LocalApp; usage: Usage }) {
  const campaigns = campaignsUsing(use(usage), app.app_id);
  if (!campaigns) return "On your server";
  return campaigns.length ? <>Used by <Campaigns campaigns={campaigns} /></> : "Not used by a campaign yet";
}

/** On an app that isn't installed: the campaigns that wait for it, in its foot, and a tag at its top. */
export function WaitingFor({ app, usage }: { app: LocalApp; usage: Usage }) {
  return <Suspense fallback={null}><Waiting app={app} usage={usage} /></Suspense>;
}

function Waiting({ app, usage }: { app: LocalApp; usage: Usage }) {
  const campaigns = campaignsNeeding(use(usage), app.app_id);
  if (!campaigns) return null;
  return campaigns.length ? <>For <Campaigns campaigns={campaigns} /></> : "Not used yet";
}

export function NeededTag({ app, usage }: { app: LocalApp; usage: Usage }) {
  return <Suspense fallback={null}><Needed app={app} usage={usage} /></Suspense>;
}

function Needed({ app, usage }: { app: LocalApp; usage: Usage }) {
  return campaignsNeeding(use(usage), app.app_id)?.length ? <em className="app-tag" data-tone="needed">Needed</em> : null;
}

/** The banner at the top while campaigns wait for apps that aren't on the server yet. */
export function NeededApps({ apps, usage, busy, onInstall }: { apps: LocalApp[]; usage: Usage; busy: boolean; onInstall: (app: LocalApp) => void }) {
  return <Suspense fallback={null}><Banner apps={apps} usage={usage} busy={busy} onInstall={onInstall} /></Suspense>;
}

function Banner({ apps, usage, busy, onInstall }: { apps: LocalApp[]; usage: Usage; busy: boolean; onInstall: (app: LocalApp) => void }) {
  const known = use(usage);
  const needed = apps.filter((app) => campaignsNeeding(known, app.app_id)?.length);
  if (!needed.length) return null;
  const waiting = [...new Map(needed.flatMap((app) => campaignsNeeding(known, app.app_id) ?? []).map((campaign) => [campaign.id, campaign])).values()];
  return <section className="app-needed" aria-labelledby="apps-needed">
    <span className="app-stack" aria-hidden="true">{needed.slice(0, 3).map((app) => <AppLogo key={app.app_id} app={app} />)}</span>
    <div>
      <h2 id="apps-needed">{waiting.length === 1 ? `${waiting[0].name} is waiting for ${needed.length === 1 ? "an app" : needed.length === 2 ? "two apps" : `${needed.length} apps`}`
        : `${waiting.length} campaigns are waiting for apps`}</h2>
      <p>Install {nameList(needed)}{needed.length > 1 ? ", one at a time" : ""}. Then connect them in the campaign.</p>
    </div>
    <button type="button" className="app-primary" disabled={busy} onClick={() => onInstall(needed[0])}>
      {needed.length === 1 ? "Install it" : `Install ${needed[0].name}`}</button>
  </section>;
}

/** In the confirmation, before an app is removed: who uses it, each a way to where it is disconnected. */
export function RemovalNote({ app, usage }: { app: LocalApp; usage: Usage }) {
  return <Suspense fallback={<p className="ds-note" role="status">Checking which campaigns use {app.name}…</p>}><Removal app={app} usage={usage} /></Suspense>;
}

function Removal({ app, usage }: { app: LocalApp; usage: Usage }) {
  const campaigns = campaignsUsing(use(usage), app.app_id);
  if (!campaigns) return <p className="ds-note">OMA couldn’t see which campaigns use {app.name}. It looks again before it removes anything.</p>;
  if (!campaigns.length) return null;
  const one = campaigns.length === 1;
  return <p className="ds-warn">
    {campaigns.map(({ id, name }, index) => <Fragment key={id}>
      {index > 0 && (index === campaigns.length - 1 ? " and " : ", ")}<Link href={campaignToolsPath(id)}>{name}</Link>
    </Fragment>)}
    {" "}{one ? "uses" : "use"} {app.name}. Disconnect it {one ? "there" : "in each of them"}, or switch to another app, before you remove it.
  </p>;
}
