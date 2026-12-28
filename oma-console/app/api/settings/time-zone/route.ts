import { getSessionUser } from "@/lib/auth/dal";
import { ownerTimeZoneResponse } from "@/lib/server/settings/owner-time-zone-http";

async function handle(request: Request) {
  return ownerTimeZoneResponse(request, getSessionUser);
}

export { handle as GET, handle as POST };
