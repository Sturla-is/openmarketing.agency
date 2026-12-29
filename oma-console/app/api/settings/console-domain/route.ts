import { getSessionUser } from "@/lib/auth/dal";
import { consoleDomainResponse } from "@/lib/server/settings/apps-http";
import { consoleUrlChanged, countChange } from "@/lib/server/settings/settings-events";

async function handle(request: Request) {
  return countChange(request, (asked) => consoleDomainResponse(asked, getSessionUser), consoleUrlChanged);
}

export { handle as GET, handle as POST };
