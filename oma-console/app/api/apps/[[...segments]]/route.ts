import { getSessionUser } from "@/lib/auth/dal";
import { appsResponse } from "@/lib/server/settings/apps-http";
import { countAppChange } from "@/lib/server/settings/settings-events";

type Context = RouteContext<"/api/apps/[[...segments]]">;

async function handle(request: Request, { params }: Context) {
  return appsResponse(request, (await params).segments ?? [], getSessionUser, countAppChange);
}

export { handle as GET, handle as POST };
