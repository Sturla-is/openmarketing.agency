/**
 * Counts a settings change made in the Console, once it has worked. Each route hands over its request and its handler;
 * `event` reads the few fixed words it may send from the request's JSON, never a URL, name, token or key.
 */

import { captureServerEvent } from "@/lib/server/shared/product-analytics";

type Properties = Parameters<typeof captureServerEvent>[1];
type Counted = [event: string, properties?: Properties] | null;
type Body = Record<string, unknown>;

const hostingModes = new Set(["local", "direct", "external", "tunnel", "managed-tunnel", "public-http"]);
const hostingActions = new Set(["apply", "resume", "connect", "confirm-public-access"]);
const word = (allowed: Set<string>, value: unknown) => typeof value === "string" && allowed.has(value) ? value : null;

/** A change of hosting; the preview before it (`plan`) isn't one. */
export function hostingChanged({ action, mode }: Body): Counted {
  const applied = word(hostingActions, action);
  return applied ? ["hosting_changed", { action: applied, mode: word(hostingModes, mode) }] : null;
}

/** An OMA update started from the Console; looking for one isn't counted. */
export const updateStarted = ({ action }: Body): Counted => action === "apply" ? ["oma_update_started"] : null;

const backupActions = new Set(["create", "rollback", "delete"]);
/** A backup made, deleted or gone back to; never which one. */
export function backupsChanged({ action }: Body): Counted {
  const known = word(backupActions, action);
  return known ? ["backups_changed", { action: known }] : null;
}

export const consoleUrlChanged = (): Counted => ["console_url_changed"];

export const maintenanceSwitched = ({ enabled }: Body): Counted => ["maintenance_switched", { enabled: enabled === true }];

export const sandboxSwitched = ({ enabled }: Body): Counted => ["sandbox_switched", { enabled: enabled === true }];

/** The keys and OAuth connections AI clients use, and the switch for OMA's MCP server. */
export function aiClientsChanged({ enabled, scopes, expiresInDays }: Body, method: string, connection = false): Counted {
  if (method === "PUT") return ["mcp_server_switched", { enabled: enabled === true }];
  if (method === "DELETE") return [connection ? "mcp_connection_revoked" : "mcp_key_revoked"];
  // A key made without scopes may read and write.
  return ["mcp_key_created", { can_write: !Array.isArray(scopes) || scopes.includes("oma:write"), expires: Boolean(expiresInDays) }];
}

/** The owner's yes or no to what Maintenance asked to change on the host. The host doesn't say how it went. */
export const hostRequestAnswered = ({ approve }: Body): Counted => ["sandbox_request_answered", { approved: approve === true, state: null }];

/** A message to the Maintenance agent: its length, and whether it is about an incident. */
export function maintenanceAsked({ action, message, incidentId }: Body): Counted {
  return action === "send" ? ["maintenance_message_sent", {
    about_incident: Boolean(incidentId), characters: typeof message === "string" ? message.length : 0 }] : null;
}

/** The apps OMA ships (`oma-cli/catalog/apps`) and its agent browser. An operator's own catalog can name the brand. */
export const shippedApps = new Set(["camofox", "ghost", "listmonk", "openscreen", "shlink", "umami", "wordpress"]);

/** An app's saved settings or web addresses: which app and what was done, never a value or an address. */
export function countAppChange(app: string, change: "settings" | "add" | "remove" | "confirm-public-access",
  capture: typeof captureServerEvent = captureServerEvent) {
  const name = shippedApps.has(app) ? app : "other";
  void (change === "settings" ? capture("app_settings_saved", { app: name }) : capture("app_domain_changed", { app: name, action: change }));
}

export async function countChange(request: Request, respond: (request: Request) => Promise<Response>,
  event: (body: Body, method: string) => Counted, capture: typeof captureServerEvent = captureServerEvent): Promise<Response> {
  if (request.method === "GET" || request.method === "HEAD") return respond(request);
  const asked = request.clone();
  const response = await respond(request);
  if (response.ok) {
    const body: unknown = await asked.json().catch(() => null);
    const found = event(body && typeof body === "object" && !Array.isArray(body) ? body as Body : {}, request.method);
    if (found) void capture(...found);
  } else void asked.body?.cancel().catch(() => {});
  return response;
}
