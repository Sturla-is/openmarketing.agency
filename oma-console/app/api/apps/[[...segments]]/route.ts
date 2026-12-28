import { getSessionUser } from "@/lib/auth/dal";
import { appsResponse } from "@/lib/server/settings/apps-http";

type Context = RouteContext<"/api/apps/[[...segments]]">;

async function handle(request: Request, { params }: Context) {
  return appsResponse(request, (await params).segments ?? [], getSessionUser);
}

export { handle as GET, handle as POST };
