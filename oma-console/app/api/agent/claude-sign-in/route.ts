import { getSessionUser } from "@/lib/auth/dal";
import { claudeSignInResponse } from "@/lib/server/settings/provider-auth-http";

export function POST(request: Request) {
  return claudeSignInResponse(request, getSessionUser);
}
