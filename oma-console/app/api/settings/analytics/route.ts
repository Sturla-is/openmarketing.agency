import { getSessionUser } from "@/lib/auth/dal";
import { analyticsResponse } from "@/lib/server/settings/apps-http";
import { rememberAnalytics } from "@/lib/server/shared/product-analytics";

function handle(request: Request) {
  return analyticsResponse(request, getSessionUser, rememberAnalytics);
}

export { handle as GET, handle as POST };
