/**
 * The tag for how a campaign stands right now: it needs its owner, its agents are working, or something is set to go
 * out. The Chat page's list and the Campaigns cards show the same one.
 */

import type { CampaignState } from "@/lib/chat/chat-overview";
import "./campaign-state.css";

const words: Record<CampaignState, string> = { needs: "Needs you", working: "Working", scheduled: "Scheduled" };

export function CampaignStateTag({ state }: { state: CampaignState }) {
  return <span className="campaign-state" data-state={state}><span aria-hidden="true" />{words[state]}</span>;
}
