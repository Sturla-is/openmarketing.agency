import { getSessionUser } from "@/lib/auth/dal";
import { incidentsResponse } from "@/lib/server/settings/incidents-http";

export function GET(request: Request) {
  return incidentsResponse(request, undefined, getSessionUser);
}
