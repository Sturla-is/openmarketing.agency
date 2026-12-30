"use client";

/** Whether this Console runs inside the desktop app. The server decides (`isDesktop`); the shell passes it down here. */

import { createContext, useContext } from "react";

export const DesktopMode = createContext(false);

export function useDesktopMode() {
  return useContext(DesktopMode);
}
