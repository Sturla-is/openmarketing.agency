/** The chat page's left column: the campaign that did the most this week, then each campaign's state right now. */

"use client";

import Link from "next/link";

import { CampaignStateTag } from "@/components/campaigns/campaign-state";
import { CrewAvatar } from "@/components/design-system";
import { LocalWhen } from "@/components/shared/local-time";
import { OmaIcon } from "@/components/shared/oma-icons";
import type { CampaignLine } from "@/lib/chat/chat-overview";
import "./chat-campaigns.css";

const weekday = new Intl.DateTimeFormat(undefined, { weekday: "short" });
const clock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
/** "today, 10:00", "Tue, 10:00", or the date further out. */
function when(at: Date, now: Date) {
  const days = Math.round((new Date(at).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86_400_000);
  const day = days === 0 ? "today" : days === 1 ? "tomorrow" : days < 7 ? weekday.format(at)
    : at.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return `${day}, ${clock.format(at)}`;
}

function Faces({ team }: { team: string[] }) {
  if (!team.length) return null;
  const shown = team.slice(0, 3);
  return <span className="chat-camp-faces" role="img" aria-label={team.join(", ")}>
    {shown.map((role, index) => <CrewAvatar key={`${role}-${index}`} role={role} size={22} title="" />)}
    {team.length > shown.length && <span className="chat-camp-more">+{team.length - shown.length}</span>}
  </span>;
}

export function ChatCampaigns({ lines, top }: { lines: CampaignLine[]; top?: CampaignLine }) {
  if (!lines.length) return null;
  const live = lines.some(({ state }) => state === "working");
  return <div className="chat-camps" id="beside-chat">
    {top && <section className="chat-camp-top" aria-labelledby="chat-camp-top">
      <p className="chat-camp-eyebrow"><OmaIcon name="activity" width={14} height={14} />Most active this week</p>
      <h2 id="chat-camp-top"><Link href={`/campaigns/${top.id}`}>{top.name}</Link></h2>
      <div className="chat-camp-meta">
        <span className="chat-camp-word" data-tint={top.tone}>{top.word}</span>
        <Faces team={top.team} />
      </div>
      <ul className="chat-camp-stats" aria-label="In numbers">
        <li><OmaIcon name="sent" width={15} height={15} /><b>{top.week.sent}</b> sent</li>
        <li><OmaIcon name="fileEdit" width={15} height={15} /><b>{top.week.drafts}</b> {top.week.drafts === 1 ? "draft" : "drafts"}</li>
        <li><OmaIcon name="message" width={15} height={15} /><b>{top.week.replies}</b> {top.week.replies === 1 ? "reply" : "replies"}</li>
      </ul>
    </section>}
    <section className="chat-camp-list" aria-labelledby="chat-camp-list">
      <header>
        <h2 id="chat-camp-list">Your campaigns</h2>
        {live && <span className="chat-camp-live"><span aria-hidden="true" />Live</span>}
      </header>
      <ul>
        {lines.map((line) => <li key={line.id}>
          <Link href={`/campaigns/${line.id}`}>
            <span className="chat-camp-row">
              <strong>{line.name}</strong>
              {line.state && <CampaignStateTag state={line.state} />}
            </span>
            {line.line && <span className="chat-camp-doing">{line.line}</span>}
            {line.next && <span className="chat-camp-doing">{line.next.what} goes live <LocalWhen at={new Date(line.next.at)} words={when} /></span>}
          </Link>
        </li>)}
      </ul>
    </section>
  </div>;
}
