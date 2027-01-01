/**
 * Where a card goes, as a small picture: its tile or its platform's logo. A platform without a logo, such as Product Hunt,
 * has the coloured tile Approvals draws for it, and a directory the globe.
 */

import { PlatformMark } from "@/components/publications/native/mark";
import type { CalendarPublication } from "@/lib/server/publications/agent-publications";
import { cardTile, webTile, type CampaignLook } from "./calendar-board";

export function CardMark({ item, look, size }: {
  item: Pick<CalendarPublication, "platform" | "kind">; look?: CampaignLook; size: number;
}) {
  const src = cardTile(item, look);
  // eslint-disable-next-line @next/next/no-img-element -- a small picture from public/
  const picture = <img src={src} alt="" width={size} height={size} />;
  return src === webTile ? <PlatformMark platform={item.platform} size={size} other={picture} /> : picture;
}
