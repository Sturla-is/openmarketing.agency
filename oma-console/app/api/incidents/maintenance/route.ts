import { getSessionUser } from "@/lib/auth/dal";
import { maintenanceResponse } from "@/lib/server/settings/apps-http";
import { countChange, maintenanceSwitched } from "@/lib/server/settings/settings-events";

function handle(request: Request) {
  return countChange(request, (asked) => maintenanceResponse(asked, getSessionUser), maintenanceSwitched);
}

export { handle as GET, handle as POST };
