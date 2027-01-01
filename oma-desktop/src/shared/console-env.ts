/** The Console's command and settings, as `oma-cli/src/native-compose.ts` gives them to its container, with this computer's paths. */
import { join } from 'node:path';
import { layout } from './layout';
import type { StartRequest } from './protocol';
import { homeEnv } from './system-env';

export const consoleUrl = (port: number) => `http://127.0.0.1:${port}`;

/**
 * Next.js gives its process a new name, and on a Mac that writes over the environment that others see. Then nothing proves any more that
 * it is ours, and after a crash of the helper it would run on beside the next one. So here it keeps its name.
 */
const keepName = "data:text/javascript,Object.defineProperty(process,'title',{get:()=>'node',set(){}})";
/** Windows has no signal that asks a program to stop. There the end of its input does, and the Console hears what it knows. */
const stopWithInput = "data:text/javascript,process.stdin.on('error',()=>{}).on('close',()=>process.emit('SIGTERM')).resume()";
export const consoleCommand = (node: string): [string, ...string[]] => [node, '--import', process.platform === 'win32' ? stopWithInput : keepName, '--require', './compose-startup.cjs', 'server.js'];

export function consoleEnv({ dir, ports, desktop }: Pick<StartRequest, 'dir' | 'ports' | 'desktop'>): Record<string, string> {
  const at = layout(dir), local = (port: number) => `http://127.0.0.1:${port}`, key = (name: string) => join(at.keys, `${name}.key`);
  return {
    ...desktop, LANG: 'C', ...homeEnv(at.console),
    NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1', OMA_ENVIRONMENT: 'production',
    // Only this computer: the Console listens on the loopback address, over plain HTTP.
    HOSTNAME: '127.0.0.1', PORT: String(ports.console), OMA_CONSOLE_PORT: String(ports.console),
    OMA_APP_URL: consoleUrl(ports.console), OMA_COOKIE_SECURE: 'false',
    // The app makes the only account itself, before the window opens. No page or program may take it first.
    OMA_REGISTRATION_ENABLED: 'false',
    OMA_DATA_DIR: at.console, OMA_STATIC_DIR: at.static,
    OMA_AGENT_URL: local(ports.gateway), OMA_AGENT_API_KEY_FILE: key('gateway'),
    OMA_WORKSPACE_URL: local(ports.workspace), OMA_WORKSPACE_API_KEY_FILE: key('workspace'),
    OMA_APP_MANAGER_URL: local(ports.appManager), OMA_APP_MANAGER_API_KEY_FILE: key('app-manager'),
    OMA_INCIDENTS_API_KEY_FILE: key('incidents'), OMA_EXTERNAL_MCP_ADMIN_KEY_FILE: key('external-mcp-admin'),
  };
}
