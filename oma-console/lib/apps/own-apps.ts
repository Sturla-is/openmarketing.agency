/** The apps of OMA that a setup question offers to install: their names. */

export const ownApps: Record<string, { name: string }> = {
  wordpress: { name: "WordPress" },
  umami: { name: "Umami" },
};

/** A question around the name of the app it offers to install, or nothing when it names none. */
export function askedApp(ask: string, options: { install?: string }[]) {
  const id = options.find(({ install }) => install)?.install;
  const app = id ? ownApps[id] : undefined;
  const at = app ? ask.indexOf(app.name) : -1;
  return id && app && at >= 0 ? { id, ...app, before: ask.slice(0, at), after: ask.slice(at + app.name.length) } : undefined;
}
