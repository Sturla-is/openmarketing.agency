/** Exports the OpenUI component schema used to generate and validate document layouts for server-side prompts and validation. Run with `node --import tsx`. */

import { writeFileSync } from "node:fs";
import { documentLibrary } from "../lib/documents/document-library.tsx";

const target = new URL("../lib/server/documents/document-library.spec.json", import.meta.url);
writeFileSync(target, JSON.stringify(documentLibrary.toSpec()) + "\n");
