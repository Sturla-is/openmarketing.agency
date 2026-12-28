/** Exports the OpenUI schema of the components a team-lead reply can carry, for the chat's notes and their tests. Run with `node --import tsx`. */

import { writeFileSync } from "node:fs";
import { replyLibrary } from "../lib/chat/reply-library.tsx";

const target = new URL("../lib/server/chat/reply-library.spec.json", import.meta.url);
writeFileSync(target, JSON.stringify(replyLibrary.toSpec()) + "\n");
