/** What an empty chat offers to start from beside a page that has requests of its own, by the page's place in the sidebar. */

import type { OmaIconName } from "@/components/shared/oma-icons";
import type { RailId } from "@/lib/shared/console-rail";

export type ChatRequest = { text: string; icon: OmaIconName };

/** One press sends a request, so each reads as something a person would say. They fit one line of the side chat. */
export const pageRequests: { readonly [page in RailId]?: readonly ChatRequest[] } = {
  calendar: [
    { text: "Add a post on Tuesday", icon: "pencil" },
    { text: "Move a post to another day", icon: "calendar16" },
    { text: "Fill next week", icon: "play" },
  ],
};
