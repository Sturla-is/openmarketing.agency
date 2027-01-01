/** The Console's own address, as the browser reached it: "" while the server renders, so both agree. */

"use client";

import { useSyncExternalStore } from "react";

const never = () => () => {};
const browserOrigin = () => window.location.origin;
const serverOrigin = () => "";

export function useOrigin() {
  return useSyncExternalStore(never, browserOrigin, serverOrigin);
}
