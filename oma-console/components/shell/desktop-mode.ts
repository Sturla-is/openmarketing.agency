"use client";

/** Whether this Console runs inside the desktop app. The server decides (`isDesktop`); the shell passes it down here. */

import { createContext, useContext } from "react";

import { plainWords } from "@/lib/desktop/plain-words";

export const DesktopMode = createContext(false);

export function useDesktopMode() {
  return useContext(DesktopMode);
}

const asItIs: typeof plainWords = (text) => text;

/** Turns a message for the owner into the desktop app's plain words. On a server it stays as it is. */
export function usePlainWords() {
  return useDesktopMode() ? plainWords : asItIs;
}
