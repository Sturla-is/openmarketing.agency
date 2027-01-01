/** A link whose only words are its address: a page of OMA's own by its name, any other by where it goes, "clozva.shop/about". */

"use client";

import { useOrigin } from "@/components/shared/use-origin";
import { ownPageName } from "@/lib/shared/own-links";

/** An address without its scheme, www, or trailing slash: "clozva.shop/about". */
function shortAddress(url: string) {
  try {
    const parsed = new URL(url);
    return parsed.hostname.replace(/^www\./, "") + (parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/$/, "")) + parsed.search;
  } catch {
    return url;
  }
}

export function AddressLink({ url, title, className }: { url: string; title?: string | null; className?: string }) {
  const own = ownPageName(url, useOrigin());
  // Another site's full address stays in the link's title.
  return <a className={className} href={url} title={title ?? (own ? undefined : url)} target="_blank" rel="noopener noreferrer nofollow">
    {own ?? shortAddress(url)}</a>;
}
