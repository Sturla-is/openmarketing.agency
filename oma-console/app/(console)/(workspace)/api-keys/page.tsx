/** The API keys moved to Connections → AI clients; old links still lead there. */

import { redirect } from "next/navigation";

export default function ApiKeysPage() {
  redirect("/settings/mcp#api-keys");
}
