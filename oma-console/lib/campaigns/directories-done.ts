/** What the Overview says once a listings campaign has no directory left to list on. */

import type { DirectoriesDone } from "@/lib/server/campaigns/campaign-progress";

const nextCampaigns: Record<string, string> = { "seo-blog-engine": "an SEO blog", "product-hunt-launch": "a Product Hunt launch" };

function count(number: number, one: string, many = `${one}s`) {
  return `${number} ${number === 1 ? one : many}`;
}

export function directoriesDoneWords(done: DirectoriesDone) {
  const results = [
    done.live && `${done.live} live`,
    done.inReview && `${done.inReview} waiting for the directory’s review`,
    done.already && `${done.already} already had you`,
    done.you && `${done.you} waiting for you`,
    done.skipped && `${done.skipped} skipped`,
  ].filter(Boolean).join(" · ");
  const next = done.nextPlays.map((play) => nextCampaigns[play]).filter(Boolean);
  return {
    title: done.state === "done" ? "All directories are done" : "OMA has sent every listing it can for now",
    results,
    badges: done.badgesWaiting > 0
      ? `${count(done.badgesWaiting, "directory", "directories")} that ${done.badgesWaiting === 1 ? "needs" : "need"} a badge on your site ${done.badgesWaiting === 1 ? "waits" : "wait"} for GitHub. Connect it in Setup.` : "",
    then: "OMA still checks your listings every week and looks for new directories once a month.",
    next: next.length ? `A good next step: ${next.join(" or ")}.` : "",
  };
}
