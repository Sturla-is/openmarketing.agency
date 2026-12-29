import { getSessionUser } from "@/lib/auth/dal";
import { hostingResponse } from "@/lib/server/settings/apps-http";
import { countChange, hostingChanged } from "@/lib/server/settings/settings-events";

async function handle(request: Request) {
  return countChange(request, (asked) => hostingResponse(asked, getSessionUser), hostingChanged);
}

export { handle as GET, handle as POST };
