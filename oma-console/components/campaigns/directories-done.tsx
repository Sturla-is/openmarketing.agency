/** The Overview's card for a listings campaign that has listed everywhere it can: what came of it, and what to do next. */

"use client";

import { Check } from "lucide-react";
import Link from "next/link";

import { useStartChat } from "@/components/chat/ask-oma";
import { Cushion } from "@/components/design-system";
import { directoriesDoneWords } from "@/lib/campaigns/directories-done";
import { newCampaignPath, newCampaignTopic } from "@/lib/campaigns/new-campaign";
import type { DirectoriesDone } from "@/lib/server/campaigns/campaign-progress";

export function DirectoriesDoneCard({ done }: { done: DirectoriesDone }) {
  const startChat = useStartChat();
  const words = directoriesDoneWords(done);
  return (
    <section className="cmp-card cmp-finished" aria-labelledby="cmp-finished-h">
      <span className="cmp-finished-tick" aria-hidden="true"><Check size={20} strokeWidth={3} /></span>
      <div>
        <h2 id="cmp-finished-h" className="cmp-h2">{words.title}</h2>
        {words.results && <p className="cmp-finished-results">{words.results}</p>}
        {words.badges && <p>{words.badges}</p>}
        <p>{words.then} {words.next}</p>
      </div>
      {words.next && <Cushion asChild tone="navy" className="cmp-alert-go">
        <Link href={newCampaignPath} scroll={false} onNavigate={(event) => {
          if (!startChat) return;
          event.preventDefault();
          startChat(newCampaignPath, newCampaignTopic);
        }}>New campaign</Link>
      </Cushion>}
    </section>
  );
}
