import { plainWords } from "../../desktop/plain-words";
import { isDesktop } from "../shared/desktop";

/** A message for the owner: as it is on a server, in plain words in the desktop app. */
export const plain = (text: string): string => isDesktop() ? plainWords(text) : text;
