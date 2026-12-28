import { getSessionUser } from "@/lib/auth/dal";
import { modelCatalogResponse } from "@/lib/server/settings/provider-auth-http";

export function GET(request: Request) {
  return modelCatalogResponse(getSessionUser, undefined, new URL(request.url).searchParams.get("refresh") === "1");
}
