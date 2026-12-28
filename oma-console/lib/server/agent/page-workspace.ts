/**
 * The agent workspace for one page load. The layout, the page and the chat beside it each need it, and oma-agent
 * answers one read at a time, a few hundred milliseconds each, so a page load asks once and shares the answer.
 *
 * Outside a page load, as in a server action or an API route, every call reads again. A page that changes the
 * workspace before it reads, such as by refreshing a campaign's tools, calls `loadAgentWorkspace` itself.
 */

import { cache } from "react";

import { loadAgentWorkspace } from "./agent-workspace";

export const loadPageWorkspace = cache(() => loadAgentWorkspace());
