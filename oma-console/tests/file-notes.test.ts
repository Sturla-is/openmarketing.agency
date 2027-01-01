/** Verifies that the Brand pages drop the notes agents leave each other about files, and nothing else. */

import assert from "node:assert/strict";
import { test } from "node:test";

import { withoutFileNotes } from "../lib/brand/file-notes";
import { changeLayoutWords } from "../lib/documents/layout-words";

test("a bracket that only points to a file goes, and the words around it close up", () => {
  const same = (text: string, shown: string) => assert.equal(withoutFileNotes(text), shown);
  same("Third-party listings add offices (see research/channels.md). The site names no size.",
    "Third-party listings add offices. The site names no size.");
  same("Offices (see `research/channels.md` and `research/website.md` for the list) order weekly.", "Offices order weekly.");
  same("It follows the saved look (design/DESIGN.md, design/assets.md): pale pages.", "It follows the saved look: pale pages.");
  same("It opened around 18 May (third-party listing in `research/channels.md`), with two posts.", "It opened around 18 May, with two posts.");
  same("Collages (`images/spring-a.webp`, `images/spring-b.webp`).", "Collages.");
  same("No price for offices ([knowledge-base.md](../knowledge-base.md)).", "No price for offices.");
});

test("a bracket that says something else as well keeps that", () => {
  assert.equal(withoutFileNotes("No post stands out (0 winners; see `research/own/creatives.md`)."), "No post stands out (0 winners).");
  assert.equal(withoutFileNotes("They do not open ([website.md](website.md), read 31 May)."), "They do not open (read 31 May).");
  for (const text of [
    "Beans (single origin) ship fast.", "A report (CSV, PDF, JSON and Markdown).", "See [our story](https://fernway.example/story.md).",
    "Read it at https://fernway.example/notes/roast.json (in English).", "Roast dates (see the bag) matter; see you soon.",
    "The wordmark is set beside logos/mark.svg, in the same blue.", "- **Header:** `logos/mark.svg`",
  ]) assert.equal(withoutFileNotes(text), text);
});

test("a clause or a line that only points to a file goes too", () => {
  const same = (text: string, shown: string) => assert.equal(withoutFileNotes(text), shown);
  same("The listing was not found. See `research/channels.md`.", "The listing was not found.");
  same("The listing was not found; see research/channels.md.", "The listing was not found.");
  same("Read on 31 May. Research detail: `research/website.md`, `research/channels.md`.", "Read on 31 May.");
  same("Two posts exist. Evidence: config channels.social, research/own/creatives.md and design/DESIGN.md. Start there.", "Two posts exist. Start there.");
  same("Roles are named. Sources and reuse notes are in `design/assets.md`. Rules follow.", "Roles are named. Rules follow.");
  same("Exact values live in `config.yaml` (`palette`, `fonts`); this document refers to them by role. Rules follow.", "Rules follow.");
  same("It rests on the search sample in research/search.md and the market research in research/market.md.",
    "It rests on the search sample and the market research.");
  same("- Ships in 48 hours\n- **Examples:** `screenshots/home.png`, `screenshots/about.png`.\n- Pause any month", "- Ships in 48 hours\n- Pause any month");
  same("- Wide\n- **Examples:** `screenshots/home.png`; post `Dh4j` in `research/own/index.yaml` (slide `research/own/Dh4j/01.jpg`).", "- Wide");
  // A source a person can open stays.
  same("Sources: https://fernway.example/about, research/website.md", "Sources: https://fernway.example/about");
  same("Sources: https://fernway.example/about; research/website.md", "Sources: https://fernway.example/about");
  same("| research/website.md | What the site says |", "| research/website.md | What the site says |");
  same("| Who | Why |\n| --- | --- |\n| Offices | They order weekly (see research/market.md) |", "| Who | Why |\n| --- | --- |\n| Offices | They order weekly |");
});

test("something may stand in the note's place, such as a link to that research", () => {
  const link = (files: string[]) => `[${files.join("+")}]`;
  assert.equal(withoutFileNotes("Offices (see research/channels.md). More.", link), "Offices[research/channels.md]. More.");
  assert.equal(withoutFileNotes("Not found. See `research/a.md` and `research/b.md`.", link), "Not found. [research/a.md+research/b.md]");
});

test("a saved layout loses the same notes from its words, and nothing else in it changes", () => {
  const program = String.raw`root = Stack([who, more], "column", "m")
who = TextContent("Offices say \"fresh\" (see \`research/channels.md\`).\n- Weekly")
more = Callout("info", "Notes", "See research/market.md.")`.replaceAll("\\`", "`");
  const change = (text: string) => withoutFileNotes(text);
  assert.equal(changeLayoutWords(program, change), String.raw`root = Stack([who, more], "column", "m")
who = TextContent("Offices say \"fresh\".\n- Weekly")
more = Callout("info", "Notes", "")`);
  const untouched = String.raw`a = TextContent("Caf\u00e9 \/ bar")`;
  assert.equal(changeLayoutWords(untouched, change), untouched, "a string without a note stays as it was written");
});
