import { appId, campaignId, type AppAction } from "./apps";

export function readAppsSelection(query: Record<string, string | string[] | undefined>) {
  const app = appId.safeParse(query.app).data;
  const campaign = campaignId.safeParse(query.campaign).data;
  const intent = app && (query.intent === "install" || query.intent === "start") ? query.intent : undefined;
  return {
    appId: app,
    intent,
    backHref: campaign ? `/campaigns/${campaign}?view=tools` : undefined,
    invalid: (query.app !== undefined && !app) || (query.campaign !== undefined && !campaign) || (query.intent !== undefined && !intent),
  };
}

export type AppsSelection = ReturnType<typeof readAppsSelection>;

export function appState(state: string) {
  switch (state) {
    case "healthy": return { label: "Healthy", tone: "healthy", open: true };
    case "running": return { label: "Running", tone: "healthy", open: true };
    case "degraded": return { label: "Degraded", tone: "warning", open: false };
    case "unhealthy": return { label: "Unhealthy", tone: "warning", open: false };
    case "failed": return { label: "Failed", tone: "warning", open: false };
    case "needs_human": return { label: "Needs attention", tone: "warning", open: false };
    case "starting": return { label: "Starting", tone: "warning", open: false };
    case "stopping": return { label: "Stopping", tone: "warning", open: false };
    case "stopped": return { label: "Stopped", tone: "neutral", open: false };
    default: return { label: "Status unknown", tone: "neutral", open: false };
  }
}

export function appCardActions(state: string): AppAction[] {
  if (["starting", "stopping"].includes(state)) return [];
  if (state === "stopped") return ["start", "remove"];
  if (["healthy", "running", "degraded", "unhealthy", "failed", "needs_human"].includes(state)) {
    return ["stop", "restart", "remove"];
  }
  return ["remove"];
}

export type AppCampaign = { id: string; name: string };
/**
 * The campaigns with a tool connected to each app, by app id, and those with a tool that isn't connected and waits for it.
 * An app that none of them has is missing. `unread`: the campaigns OMA couldn't read.
 */
export type AppUsage = { apps: Record<string, AppCampaign[]>; waiting: Record<string, AppCampaign[]>; unread: AppCampaign[] };

/** What was found for an app. Undefined when that isn't known: no campaign OMA read has it, but it couldn't read them all. */
const known = (usage: AppUsage | undefined, found: AppCampaign[]) => found.length || usage && !usage.unread.length ? found : undefined;

/** The campaigns that use an app. */
export function campaignsUsing(usage: AppUsage | undefined, app: string): AppCampaign[] | undefined {
  return known(usage, usage?.apps[app] ?? []);
}

/** The campaigns that need an app that isn't on the server: their tool waits for it, or was connected to it before it was removed. */
export function campaignsNeeding(usage: AppUsage | undefined, app: string): AppCampaign[] | undefined {
  return known(usage, [...usage?.apps[app] ?? [], ...usage?.waiting[app] ?? []]);
}

const list = new Intl.ListFormat("en-GB", { type: "conjunction" });

/** Names in a sentence, such as "Ghost, Listmonk and WordPress". */
export const nameList = (items: { name: string }[]) => list.format(items.map(({ name }) => name));
