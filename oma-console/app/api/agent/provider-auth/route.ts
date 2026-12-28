import { getSessionUser } from "@/lib/auth/dal";
import { providerAuthResponse } from "@/lib/server/settings/provider-auth-http";

export function POST(request: Request) {
  return providerAuthResponse(request, getSessionUser);
}
