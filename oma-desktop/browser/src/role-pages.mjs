/**
 * The pages of one role, in one list, wherever each of them is. Whoever opens, closes or moves a page says so here:
 *
 *   in    the agent opens one, the person's window is made for one, or a server shows one that a site has opened
 *   out   the agent closes it, or it is gone from its server and nobody keeps it (`seen`), or it doesn't open any more
 *
 * A page that is open nowhere right now (`now` is empty) stays in the list, and opens again when somebody asks for it: its
 * role is on the way, its browser has ended, or the person has closed its window.
 */

// Camofox gives a role ten tabs, and closes the oldest for a new one.
const MOST = 10;

export class RolePages {
  /** By `id`, the one that agents know: { id, now?, url, group, fields, ours, closing?, tries, opening? }. `now` is the id in
   *  the server that has it, `ours` says that it was opened for the agent and not by a site, `opening` is the promise. */
  #all = new Map();
  /** Counts what happens here. What a server said before the latest is old. */
  turn = 0;

  /** All but those that the agent is closing. */
  get all() { return [...this.#all.values()].filter(({ closing }) => !closing); }
  get away() { return this.all.filter(({ now }) => !now); }

  add({ id, now, url = 'about:blank', group, ours = true }) {
    const page = this.#all.get(id) ?? { id, fields: [], tries: 0 };
    this.#all.set(id, Object.assign(page, { now, url, group, ours: ours || page.ours }));
    this.#changed();
    return page;
  }

  /** It is open again, as `now`. A server may have shown it already before it said that it is this one. */
  opened(page, now) {
    for (const other of this.#all.values()) if (other !== page && other.now === now) this.#all.delete(other.id);
    Object.assign(page, { now, tries: 0 });
    this.#changed();
  }

  /** The agent closes these. Until the server has said so they are neither shown nor kept. Not `yet` when it refused. */
  closing(pages, yet = true) { for (const page of pages) page.closing = yet; }

  drop(pages) {
    for (const { id } of pages) this.#all.delete(id);
    this.#changed();
  }

  /** The role's session has ended, so none of them is open. */
  left() {
    for (const page of this.#all.values()) if (page.closing) this.#all.delete(page.id); else page.now = undefined;
    this.#changed();
  }

  /** What the role's server has open now, `ours` when it isn't known yet. Of those that are gone, `keeps` says which stay in the list. */
  seen(tabs, { ours, keeps }) {
    const busy = this.all.some(({ opening }) => opening); // one that isn't known may be the page that is being opened
    for (const { tabId, url, listItemId: group } of tabs) {
      const page = [...this.#all.values()].find(({ now }) => now === tabId);
      if (!page && !busy) this.add({ id: tabId, now: tabId, url, group, ours });
      if (page && page.url !== url) page.fields = []; // they were typed on another page
      if (page) Object.assign(page, { url, group });
    }
    for (const page of this.#all.values()) {
      if (!page.now && !page.closing || tabs.some(({ tabId }) => tabId === page.now)) continue;
      if (!page.closing && keeps(page)) page.now = undefined; else this.#all.delete(page.id);
      this.#changed();
    }
    return this.named(tabs).filter(({ tabId }) => this.#all.has(tabId) && !this.#all.get(tabId).closing);
  }

  /** The tabs of a server with the ids that agents know. */
  named(tabs) {
    return tabs.map((tab) => { const id = this.rename(tab.tabId, true); return { ...tab, tabId: id, targetId: id }; });
  }

  /** Puts the ids of the server in place of those that agents know, or `back`. */
  rename(text, back = false) {
    for (const { id, now } of this.#all.values()) if (now && now !== id) text = back ? text.replaceAll(now, id) : text.replaceAll(id, now);
    return text;
  }

  #changed() {
    this.turn++;
    for (const page of this.#all.values()) {
      if (this.#all.size <= MOST) return;
      if (!page.now && !page.opening) this.#all.delete(page.id);
    }
  }
}
