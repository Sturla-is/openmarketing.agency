/** Serve only declared brand files to the signed-in console owner. `?preview` draws an SVG that shows nothing by itself. */
import { getSessionUser } from "@/lib/auth/dal";
import { svgPreview } from "@/lib/brand/icon-sheet";
import { loadBrandAsset, WorkspaceRequestError } from "@/lib/server/agent/agent-workspace";

const headers = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'",
};

export async function GET(request: Request, { params }: { params: Promise<{ id: string; asset: string }> }) {
  if (!await getSessionUser()) return new Response(null, { status: 401, headers });
  const { id, asset } = await params;
  try {
    const result = await loadBrandAsset(id, asset);
    if (!result) return new Response(null, { status: 404, headers });
    const asked = new URL(request.url).searchParams;
    const download = asked.has("download") || result.mediaType === "application/octet-stream";
    let content = Buffer.from(result.content, "base64");
    if (asked.has("preview") && !download && result.mediaType === "image/svg+xml") {
      const shown = svgPreview(content.toString("utf8"));
      // The card then says that the file can't be shown, where a blank picture would say nothing.
      if (!shown) return new Response(null, { status: 415, headers });
      content = Buffer.from(shown);
    }
    const filename = encodeURIComponent(result.filename.toWellFormed()).replace(/['()*]/g, (char) =>
      "%" + char.charCodeAt(0).toString(16).toUpperCase());
    return new Response(new Uint8Array(content), {
      headers: {
        ...headers,
        "Content-Type": download ? "application/octet-stream" : result.mediaType,
        "Content-Disposition": `${download ? "attachment" : "inline"}; filename*=UTF-8''${filename}`,
      },
    });
  } catch (error) {
    if (!(error instanceof WorkspaceRequestError)) throw error;
    return new Response(null, { status: error.status === 503 ? 503 : 502, headers });
  }
}
