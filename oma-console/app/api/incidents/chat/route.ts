import { getSessionUser } from "@/lib/auth/dal";
import { maintenanceChatResponse } from "@/lib/server/chat/maintenance-chat";

function handle(request: Request) {
  return maintenanceChatResponse(request, getSessionUser);
}

export { handle as GET, handle as POST };
