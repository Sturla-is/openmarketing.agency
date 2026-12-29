import { getSessionUser } from "@/lib/auth/dal";
import { sandboxResponse } from "@/lib/server/sandbox/sandbox";
import { countChange, sandboxSwitched } from "@/lib/server/settings/settings-events";

async function handle(request: Request) {
  return countChange(request, (asked) => sandboxResponse(asked, getSessionUser), sandboxSwitched);
}

export { handle as GET, handle as POST };
