/** What "New campaign" hands to the chat beside the page: a chip naming it, what an empty chat offers, and the words for OMA. */

import type { ChatTopic } from "@/components/chat/ask-oma";

export const newCampaignPath = "/campaigns?chat=new";

export const newCampaignTopic: ChatTopic = {
  label: "New campaign",
  // `splitAbout` (`lib/chat/chat-about.ts`) takes these words off the message the chat shows.
  prefix: "[New campaign. I want to add a new campaign, not change one I have.\nWhat I say:]",
  start: {
    text: "What should your new campaign do?",
    hint: "Describe your campaign…",
    requests: [
      { text: "Suggest a campaign for my brand", icon: "play" },
      { text: "Get more visitors from search", icon: "chart" },
      { text: "Grow my social media", icon: "message" },
      { text: "Write a newsletter", icon: "pencil" },
    ],
  },
};
