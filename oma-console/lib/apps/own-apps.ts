/** The apps of OMA that a setup question offers to install, by name, and what each app of the catalog does for the owner. */

export const ownApps: Record<string, { name: string }> = {
  wordpress: { name: "WordPress" },
  umami: { name: "Umami" },
};

/** The catalog describes an app by what it is built with, for whoever runs the server. The owner reads what it's for. */
const purposes: Record<string, string> = {
  wordpress: "Run your own blog and newsletter.",
  ghost: "Run a blog with members and a newsletter, instead of WordPress.",
  listmonk: "Send newsletters to your own mailing list.",
  umami: "See how many people visit your site, and where they come from.",
  shlink: "Make short links, and count who clicks them.",
  openscreen: "Record demo videos of your product. Only your agents use it.",
};

/** What an app does, in one line. One this Console doesn't know yet keeps the catalog's own text. */
export const appPurpose = (app: { app_id: string; description: string }) => purposes[app.app_id] ?? app.description;

/** A question around the name of the app it offers to install, or nothing when it names none. */
export function askedApp(ask: string, options: { install?: string }[]) {
  const id = options.find(({ install }) => install)?.install;
  const app = id ? ownApps[id] : undefined;
  const at = app ? ask.indexOf(app.name) : -1;
  return id && app && at >= 0 ? { id, ...app, before: ask.slice(0, at), after: ask.slice(at + app.name.length) } : undefined;
}
