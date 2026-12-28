/**
 * The icons OpenUI's components load by name, kept in one file the browser fetches once. The packages' own map
 * (`lucide-react/dynamicIconImports`) has an import for each of its 1,912 names, and Turbopack made a chunk of every one
 * of them, several times over, for each page that can show a reply or a document. `next.config.ts` puts this map in its
 * place. `openui-icons` is the lucide version OpenUI ships: ours is newer and no longer has the brands' icons.
 */

import type { ComponentType } from "react";

import names from "./icon-names.json";

type IconModule = { default: ComponentType };

/** How lucide exports a name: "arrow-up-1-0" is ArrowUp10 and "grid-2-x-2" is Grid2X2. */
const exportName = (name: string) => name.replace(/(?:^|-)(\w)/g, (_, letter: string) => letter.toUpperCase());

async function loadIcon(name: string): Promise<IconModule> {
  const { default: icons } = await import("openui-icons/dist/cjs/lucide-react.js");
  return { default: icons[exportName(name)] };
}

const iconImports: Record<string, () => Promise<IconModule>> = Object.fromEntries(names.map((name) => [name, () => loadIcon(name)]));

export default iconImports;
