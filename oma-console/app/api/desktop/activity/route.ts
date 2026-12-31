/** What heavy work the desktop app does now, the owner's Pause, Resume and Start now, and how much of the computer it may use. Only in the desktop app. */

import { cookies } from "next/headers";

import { me } from "@/lib/auth/backend";
import { ACCESS_COOKIE } from "@/lib/auth/cookies";
import { heavyWorkResponse, owner } from "@/lib/server/desktop/heavy-work";

const signedIn = async () => owner((await cookies()).get(ACCESS_COOKIE)?.value, me);

export function GET(request: Request) {
  return heavyWorkResponse(request, signedIn);
}

export function POST(request: Request) {
  return heavyWorkResponse(request, signedIn);
}
