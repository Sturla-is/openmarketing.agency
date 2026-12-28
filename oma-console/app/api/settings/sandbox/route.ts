import { getSessionUser } from "@/lib/dal";
import { sandboxResponse } from "@/lib/server/sandbox";
import { countChange, sandboxSwitched } from "@/lib/server/settings-events";

async function handle(request: Request) {
  return countChange(request, (asked) => sandboxResponse(asked, getSessionUser), sandboxSwitched);
}

export { handle as GET, handle as POST };
