"use client";

/** Whether the page is scrolled down. A few pixels don't count: the page still shows its top then. */

import { useSyncExternalStore } from "react";

const aFewPixels = 24;

function subscribe(listener: () => void) {
  window.addEventListener("scroll", listener, { passive: true });
  return () => window.removeEventListener("scroll", listener);
}

export function useScrolled() {
  return useSyncExternalStore(subscribe, () => window.scrollY > aFewPixels, () => false);
}
