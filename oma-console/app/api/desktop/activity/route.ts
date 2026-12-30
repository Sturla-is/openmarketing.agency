/** What heavy work the desktop app does now, the owner's Pause, Resume and Start now, and how much of the computer it may use. Only in the desktop app. */

import { getSessionUser } from "@/lib/auth/dal";
import { heavyWorkResponse } from "@/lib/server/desktop/heavy-work";

export function GET(request: Request) {
  return heavyWorkResponse(request, getSessionUser);
}

export function POST(request: Request) {
  return heavyWorkResponse(request, getSessionUser);
}
