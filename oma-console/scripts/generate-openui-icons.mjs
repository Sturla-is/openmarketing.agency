/** Lists the icon names OpenUI's components can load, for `lib/openui/icons.ts`. Run with `node --import tsx` after an update of `@openuidev/react-ui`. */

import { writeFileSync } from "node:fs";
import iconImports from "openui-icons/dynamicIconImports.mjs";

const target = new URL("../lib/openui/icon-names.json", import.meta.url);
writeFileSync(target, JSON.stringify(Object.keys(iconImports)) + "\n");
