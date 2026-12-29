import { getSessionUser } from "@/lib/auth/dal";
import { updatesResponse } from "@/lib/server/settings/apps-http";
import { countChange, updateStarted } from "@/lib/server/settings/settings-events";

async function handle(request: Request) {
  return countChange(request, (asked) => updatesResponse(asked, getSessionUser), updateStarted);
}

export { handle as GET, handle as POST };
