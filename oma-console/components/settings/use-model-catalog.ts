/**
 * The agent's providers and models, for the forms that choose one.
 *
 * A page that already has the list hands it over, so it shows at once. Without it the fields say they are loading, and it
 * is asked for again and again until it is there: an agent that still starts has none to give yet, and that is no reason
 * to have the owner reload the page.
 */

"use client";

import { useCallback, useEffect, useState } from "react";

import { modelCatalog, type ModelCatalog } from "@/lib/settings/model-catalog";

/** How long the fields only say they are loading. After that a provider can be typed in, while the list is still asked for. */
const PATIENCE = 15_000;
const FIRST_WAIT = 1_000, LONGEST_WAIT = 8_000;

async function readCatalog(refresh: boolean, signal: AbortSignal): Promise<ModelCatalog> {
  const response = await fetch(`/api/agent/model-catalog${refresh ? "?refresh=1" : ""}`, { signal, cache: "no-store" });
  if (!response.ok) throw new Error(String(response.status));
  return modelCatalog.parse(await response.json());
}

/** Reads the list until there is one, a little later each time; undefined once it is called off. */
export async function waitForCatalog(signal: AbortSignal): Promise<ModelCatalog | undefined> {
  for (let wait = FIRST_WAIT; !signal.aborted; wait = Math.min(2 * wait, LONGEST_WAIT)) {
    const list = await readCatalog(false, signal).catch(() => undefined);
    if (list) return list;
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
  return undefined;
}

/** The agent's saved list comes first, then a live one replaces it, so new models appear without asking.
 *  `reload(true)` has the agent rediscover models live, e.g. right after an account sign-in. */
export function useModelCatalog(known?: ModelCatalog) {
  const [catalog, setCatalog] = useState(known);
  const [failed, setFailed] = useState(false);
  const [request, setRequest] = useState({ version: 0, refresh: false });
  const [refreshing, setRefreshing] = useState(false);
  const reload = useCallback((refresh = false) => {
    if (refresh) setRefreshing(true);
    setRequest((value) => ({ version: value.version + 1, refresh }));
  }, []);
  useEffect(() => {
    const first = request.version === 0;
    const controller = new AbortController(), { signal } = controller;
    const late = first ? setTimeout(() => setFailed(true), PATIENCE) : undefined;
    // A list that already shows stays usable when a later read fails.
    (first ? waitForCatalog(signal) : readCatalog(request.refresh, signal).catch(() => undefined)).then((list) => {
      if (signal.aborted) return;
      if (list) setCatalog(list);
      setRefreshing(false);
      if (first && list) reload(true);
    });
    return () => { clearTimeout(late); controller.abort(); };
  }, [request, reload]);
  return { catalog, failed: failed && !catalog, reload, refreshing };
}
