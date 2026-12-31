/**
 * A tool call from an MCP App view, sent to the view's own server through oma-agent. A change answers 409
 * `confirmation_required` until the owner confirms it in the Console and the view's host retries with `confirmed`.
 */

import { json } from "@/lib/server/shared/http";
import { callMcpAppTool } from "@/lib/server/chat/mcp-apps";
import { captureServerEvent } from "@/lib/server/shared/product-analytics";
import { appRoute } from "../../../respond";

export async function POST(request: Request, { params }: RouteContext<"/api/chat/mcp-apps/[id]/tools/call">) {
  const { id } = await params;
  return appRoute(request, async (body) => {
    const { status, body: answer } = await callMcpAppTool(id, body);
    // A widget's button or form in the chat. Not which tool: a server the owner added can name the brand.
    void captureServerEvent("chat_widget_used", { outcome: status === 409 ? "asked_to_confirm" : status < 400 ? "success" : "failure" });
    return json(answer, status);
  });
}
