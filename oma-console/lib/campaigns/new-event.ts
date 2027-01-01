/** What "Add Event" on the Calendar hands to the chat beside the page: a new chat that asks what should go out, and when. */

import type { ChatTopic } from "@/components/chat/ask-oma";

/**
 * `days` names the days the calendar shows to OMA, such as "the week starting 2027-01-04", and `shown` to the person, such
 * as "week of Jan 4": the chat keeps them when the calendar goes on to other days, so its chip says which ones it means.
 * `zone` is the time zone the calendar shows them in.
 */
export const newEventTopic = (days: string, zone: string, shown: string): ChatTopic => ({
  label: `New event · ${shown}`,
  // `splitAbout` (`lib/chat/chat-about.ts`) takes these words off the message the chat shows.
  prefix: `[New event. I want something new on the calendar, which shows ${days} (${zone}).\nWhat I say:]`,
  start: {
    text: "What should go out, and when?",
    hint: "A LinkedIn post about our new feature, Tuesday morning",
    requests: [
      { text: "A LinkedIn post on Tuesday morning", icon: "message" },
      { text: "A blog article next week", icon: "pencil" },
      { text: "An email to my readers on Monday", icon: "sent" },
    ],
  },
});
