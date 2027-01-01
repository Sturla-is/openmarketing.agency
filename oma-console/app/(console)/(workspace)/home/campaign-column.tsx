/**
 * Home's column beside the chat: the campaign that did the most this week, and what each campaign is doing right now.
 * The console shell draws the chat across the rest of the screen, with the conversation from `?chat=`.
 */

import { ChatCampaigns } from "@/components/chat/chat-campaigns";
import { OmaSurvey } from "@/components/shell/oma-survey";
import { mostActive } from "@/lib/chat/chat-overview";
import { requireUser } from "@/lib/auth/dal";
import { surveyOpen } from "@/lib/server/settings/survey";

import { readHomeLines } from "./home-read";

export async function CampaignColumn() {
  const user = await requireUser();
  const { lines, published } = await readHomeLines();
  // With a post out, the person has seen OMA do its whole job: the moment to ask how it went.
  const ask = published && await surveyOpen(user.id);
  return <>
    <ChatCampaigns lines={lines} top={mostActive(lines)} />
    {ask && <OmaSurvey />}
  </>;
}
