import { getSessionUser } from "@/lib/auth/dal";
import { backupsResponse } from "@/lib/server/settings/apps-http";
import { backupsChanged, countChange } from "@/lib/server/settings/settings-events";

async function handle(request: Request) {
  return countChange(request, (asked) => backupsResponse(asked, getSessionUser), backupsChanged);
}

export { handle as GET, handle as POST };
