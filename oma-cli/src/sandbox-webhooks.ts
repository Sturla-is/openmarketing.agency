// Webhook routes with a script: with the sandbox on their script doesn't run, and the route drops every event
// (oma-agent/gateway/platforms/webhook_filters.py).
import { closeSync, constants, fstatSync, openSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const limit = 4 * 1024 ** 2;

/** A YAML or JSON file of the agent account, or nothing when it can't be read: this is only for a warning. */
function read(path: string): unknown {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = fstatSync(fd);
    return info.isFile() && info.size <= limit ? Bun.YAML.parse(readFileSync(fd, 'utf8')) : undefined;
  } catch { return undefined; }
  finally { if (fd !== undefined) closeSync(fd); }
}
const at = (value: unknown, ...keys: string[]): unknown => keys.reduce<unknown>((found, key) =>
  found && typeof found === 'object' ? (found as Record<string, unknown>)[key] : undefined, value);

/** The names of the routes in use that have a script, from every agent's settings. */
export function webhooksWithScripts(oma: string): string[] {
  const home = join(oma, 'agent');
  let profiles: string[] = [];
  try { profiles = readdirSync(join(home, 'profiles')); } catch { /* No other agents. */ }
  const routes = [home, ...profiles.map(name => join(home, 'profiles', name))].map(folder => at(read(join(folder, 'config.yaml')), 'platforms', 'webhook'))
    .filter(webhook => at(webhook, 'enabled') !== false).map(webhook => at(webhook, 'extra', 'routes'));
  return [...new Set([...routes, read(join(home, 'webhook_subscriptions.json'))].flatMap(found => Object.entries(found && typeof found === 'object' ? found : {}))
    .filter(([, route]) => at(route, 'script') && at(route, 'enabled') !== false).map(([name]) => name.replace(/[^\x20-\x7e]/g, '?').slice(0, 100)))].sort();
}

/** What the owner has to know about them when the sandbox comes on. */
export function webhookNote(oma: string) {
  const routes = webhooksWithScripts(oma);
  return routes.length ? `Webhook scripts don't run while the sandbox is on, and these routes drop every event: ${routes.join(', ')}. Take the script out of each route, or turn the sandbox off again.` : undefined;
}
