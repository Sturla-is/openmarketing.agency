/**
 * The host service of the server version (`oma-cli/src/host-app-manager.ts`) without its apps, domains, tunnels, updates and
 * backups, which OMA Desktop doesn't have. The agent and the Console still ask it: for the installed apps (none), whether
 * agents' commands are isolated (always), whether usage data may be sent, and for changes to this computer (refused). It also
 * holds the port, so no other program can stand there and collect OMA's keys.
 */
import { analyticsChoice } from './analytics';
import { sandboxState } from './extra-parts';
import { AppBridgeError, reply, serveHostAppManager, type AppManagerBackend } from '../../oma-cli/src/host-app-manager';
import type { BrokerHostService } from '../../oma-cli/src/broker-host-service';

const none = (): never => { throw new AppBridgeError('unavailable'); };
const noApps: AppManagerBackend = {
  inventory: async () => ({ instance_id: null, initialized: false, apps: [] }),
  preview: async () => none(),
  execute: async () => none(),
};

/** What the broker may ask of this computer. There is nothing here to look at or to change, so only the empty lists answer. */
const noHost: BrokerHostService = {
  async handle(request: Request) {
    const { pathname } = new URL(request.url);
    if (request.method === 'GET' && pathname === '/broker/addresses') return reply({ addresses: [] });
    if (request.method === 'POST' && pathname === '/broker/app-copy/addresses') return reply({ addresses: [] });
    if (request.method === 'GET' && pathname === '/broker/approvals') return reply({ approvals: [] });
    return reply({ error: 'OMA on this computer has no installed apps, domains or tunnels to manage.' }, 403);
  },
  running: () => false,
  waitFor() { /* no change ever runs here */ },
  async close() { /* nothing is open */ },
} as unknown as BrokerHostService;

export function serveHost({ port, credentials, brokerKey, desktop, oma }: {
  port: number; brokerKey: string; oma: string; desktop: Record<string, string>;
  credentials: { operatorKey: string; inventoryKey: string; provisionKey: string };
}) {
  const { operatorKey, inventoryKey, provisionKey } = credentials;
  return serveHostAppManager({ port, operatorKey, inventoryKey, provisionKey, adapter: noApps,
    broker: { key: brokerKey, service: noHost }, sandbox: () => sandboxState(desktop), analytics: analyticsChoice(oma) });
}
