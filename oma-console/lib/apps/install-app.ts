/** Installs one of OMA's own apps from start to end, and says how far it is. */

import type { AppInventory, AppOperation } from "./apps";
import { appsClient } from "./apps-client";

export type InstallState = "waiting" | "missing" | "installing" | "installed" | "stopped" | "failed";
type Client = Pick<typeof appsClient, "inventory" | "preview" | "execute" | "status">;

/** Where the app stands on the host now. One that is coming up counts as being installed. */
export function installState(inventory: AppInventory, appId: string): InstallState {
  const state = inventory.apps.find(({ app_id }) => app_id === appId)?.deployment?.state;
  if (!state) return "missing";
  if (state === "running" || state === "healthy") return "installed";
  return state === "starting" ? "installing" : "stopped";
}

const settled = ({ status }: AppOperation) => status === "succeeded" || status === "failed";

const pause = (wait: number) => new Promise((resolve) => setTimeout(resolve, wait));

/** Waits for an app that is coming up until it runs, or stopped again. */
export async function untilRunning(appId: string, signal: AbortSignal, client: Pick<Client, "inventory"> = appsClient, wait = 3000): Promise<InstallState> {
  for (;;) {
    const state = installState(await client.inventory(signal), appId);
    if (state !== "installing") return state;
    await pause(wait);
    signal.throwIfAborted();
  }
}

/** Installs the app unless the host has it, and sets up the apps runtime first where there is none yet. Ends once it runs. */
export async function installApp(appId: string, signal: AbortSignal, client: Client = appsClient, wait = 1500): Promise<InstallState> {
  async function run(action: Parameters<Client["preview"]>[0]) {
    let operation = await client.execute((await client.preview(action, signal)).plan_id);
    while (!settled(operation)) {
      await pause(wait);
      signal.throwIfAborted();
      operation = await client.status(operation.operation_id, signal);
    }
    if (operation.status === "failed") throw new Error(operation.error ?? "The host couldn’t install the app.");
  }
  let inventory = await client.inventory(signal);
  if (!inventory.initialized) {
    await run({ action: "init" });
    inventory = await client.inventory(signal);
  }
  if (installState(inventory, appId) === "missing") await run({ action: "install", app_id: appId });
  return untilRunning(appId, signal, client, wait);
}
