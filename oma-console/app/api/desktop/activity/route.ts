/** What heavy work the desktop app does now, and the owner's Pause, Resume and Start now. Only in the desktop app. */

import { getSessionUser } from "@/lib/auth/dal";
import { heavyWorkResponse } from "@/lib/server/desktop/heavy-work";

export function GET(request: Request) {
  return heavyWorkResponse(request, getSessionUser);
}

export function POST(request: Request) {
  return heavyWorkResponse(request, getSessionUser);
}
