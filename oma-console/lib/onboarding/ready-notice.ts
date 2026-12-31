/**
 * The browser notification that says the plan is ready, or that onboarding needs its owner. It is asked for on the
 * progress page and sent by that page, so the page has to stay open in a tab.
 */

export type ReadyNotice = "unsupported" | "off" | "on" | "blocked";

const noticeKey = "oma.onboarding.notice";
const listeners = new Set<() => void>();
/** Also kept here, for a browser without storage. */
let wanted = false;

const changed = () => { for (const listener of listeners) listener(); };

export function subscribeToNotice(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function readyNotice(): ReadyNotice {
  // A phone stops a tab in the background, so the page couldn't keep the promise there.
  if (!("Notification" in window) || !window.matchMedia("(hover: hover)").matches) return "unsupported";
  if (Notification.permission === "denied") return "blocked";
  let saved = wanted;
  try { saved ||= window.localStorage.getItem(noticeKey) === "on"; } catch { /* Storage is off: this page still remembers. */ }
  return saved && Notification.permission === "granted" ? "on" : "off";
}

function want(value: boolean) {
  wanted = value;
  try {
    if (value) window.localStorage.setItem(noticeKey, "on");
    else window.localStorage.removeItem(noticeKey);
  } catch { /* As above. */ }
  changed();
}

/** Asks the browser for permission, which only a click may do. */
export async function askForNotice() {
  const permission = Notification.permission === "default" ? await Notification.requestPermission() : Notification.permission;
  want(permission === "granted");
}

/** Tells an owner who asked for it and is looking elsewhere. `last`: nothing follows, so the wish is over. */
export function sendNotice(title: string, body: string, last: boolean) {
  if (readyNotice() !== "on") return;
  if (document.hidden) {
    try {
      // No shared tag: a browser swaps a tagged notification for the last one without showing it again.
      const notice = new Notification(title, { body });
      notice.onclick = () => { window.focus(); notice.close(); };
    } catch { /* This browser shows notifications another way; the tab's title still says it. */ }
  }
  if (last) want(false);
}
