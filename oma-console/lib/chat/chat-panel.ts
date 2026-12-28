/** Whether the user folded the console's chat panel away. A cookie, so the server renders the panel the way the user left it. */

export const chatMinimizedCookie = "oma-chat-minimized";

/** The `document.cookie` value that saves the choice for a year, or clears it. */
export function chatMinimizedCookieValue(minimized: boolean) {
  return `${chatMinimizedCookie}=${minimized ? "1" : ""}; Path=/; Max-Age=${minimized ? 31_536_000 : 0}; SameSite=Lax`;
}

/** The workspace chat on its own page: Home, where the person lands. */
export const chatPagePath = "/home";

/**
 * Where "Expand chat" goes: the chat page, with the same chat open and the page it left to go back to. The page's
 * own `chat` stays out of that address, since the chat goes back with whichever conversation is open by then.
 */
export function chatPageHref(pathname: string, search: string, chat: string | null) {
  const back = new URLSearchParams(search);
  back.delete("chat");
  const query = new URLSearchParams({ ...(chat && { chat }), from: pathname + (back.size ? `?${back}` : "") });
  return `${chatPagePath}?${query}`;
}
