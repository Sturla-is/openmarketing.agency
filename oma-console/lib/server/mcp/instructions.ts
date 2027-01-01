/**
 * What every connected client's model reads before it picks a tool: when OMA is the right server, where to start, when
 * to show a card, when to act with one tool and when to ask OMA's agent, and how to answer the owner.
 *
 * Clients cut long instructions: Claude Code keeps 4,096 characters (2,048 before v2.1.296), so this stays under the
 * smaller limit with what matters most first.
 */

import type { McpPrincipal } from "./keys";

const ABOUT = `Open Marketing Agency (OMA) runs the owner's marketing with AI agents: campaigns, posts, replies, emails, listings, web pages. Use it for anything about their marketing. "How is OMA doing?" asks about their campaigns.

Start here, one call each
- What's new or needs me: read_today
- How is it going, any results: read_results
- One campaign's id: list_campaigns

Answer in words, then at most one card
- read_ and list_ tools are for you: the owner sees nothing. Read what you need, then answer first, in short, everyday words.
- show_ tools draw a card for the owner. Call one, once, when they ask to see something, have to press a button, or a chart says it better. Beside a card, add one line.
- For results, show_dashboard draws only the charts you order. Pick the fewest that answer the question.
- Leave out ids, revisions and notes written for OMA's agents.`;

const ACT = `Act, or ask OMA?
- The owner decided and one tool does it: use that tool (approve, skip, reschedule, put in their words, answer a task, pause).
- It needs thought or making: send_chat_message with their own words. Write or redo a post, research, ideas, why something happened. OMA knows the brand, so don't write its posts yourself.
Example: "move the Bluebird Coffee post to 3 PM" is schedule_publication; "make it funnier" is send_chat_message.
- Approve, post, skip, delete or answer only what the owner said yes to after seeing it.
- Pass the revision you just read. If it's refused as changed, read again and ask again.`;

const READ_ONLY = `This connection can only read. For a change, give the owner the Console link, or tell them to connect again with full access (Connections → AI clients & keys).`;

export function mcpInstructions(principal: Pick<McpPrincipal, "scopes">): string {
  return [ABOUT, principal.scopes.includes("oma:write") ? ACT : READ_ONLY].join("\n\n");
}
