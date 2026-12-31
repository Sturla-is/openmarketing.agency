import { getSessionUser } from "@/lib/auth/dal";
import { maintenanceChatResponse } from "@/lib/server/chat/maintenance-chat";
import { countChange, maintenanceAsked } from "@/lib/server/settings/settings-events";

function handle(request: Request) {
  return countChange(request, (asked) => maintenanceChatResponse(asked, getSessionUser), maintenanceAsked);
}

export { handle as GET, handle as POST };
