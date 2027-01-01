/**
 * Agents leave each other notes in what they save about the brand: "(see `research/channels.md`)", "Evidence:
 * design/DESIGN.md and design/assets.md." A person can't open those files, so the Brand pages show the text without
 * the notes. Only a bracket or a clause that does nothing but point to a file goes; every other bracket stays.
 */

/** A file's path: of notes ("research/channels.md"), or of a picture ("images/og-image.png"). Never part of a web address. */
const pathTo = (endings: string) =>
  String.raw`(?<![\w/:.@-])(?:\.{1,2}/)*(?:[\w<>-][\w<>.-]*/)*[\w<>-][\w<>.-]*\.(?:${endings})(?![\w/-])(?:#[\w-]+)?`;
const notes = pathTo("md|ya?ml|json|csv");
const any = pathTo("md|ya?ml|json|csv|png|jpe?g|webp|gif|svg|avif");
/** Files as agents write them (bare, as `code`, or as a link named after the file), one or several: "`a.md`, `b.md` and `c.md`". */
function listOf(path: string) {
  const file = String.raw`(?:\[\x60?${path}\x60?\]\([^()\s]*\)|\x60${path}\x60|${path})`;
  return String.raw`${file}(?:(?:\s*,\s*(?:and\s+)?|\s+(?:and|&)\s+)${file})*`;
}
const why = String.raw`(?:\s+for\s+[\p{L}\s]{1,40})?`;
const saved = "(?:saved|recorded|listed|kept|noted|described|explained)";

/** In a bracket, a few words may stand before the file: "see research/channels.md", "third-party listing in …". */
const inBracket = new RegExp(String.raw`^(?:(?:[\p{L}\d'’-]+:?\s+){0,4}${listOf(notes)}${why}|${listOf(any)})$`, "iu");
const clauses = [
  // "See …", "Details in …".
  String.raw`(?:(?:see|read)(?:\s+also)?|(?:more|details?|full\s+\w+)\s+in)\s+${listOf(notes)}${why}`,
  // "Research detail: …": a label with nothing but files after it.
  String.raw`(?:[\p{L}'’-]+\s+){0,3}[\p{L}'’-]+:\s*${listOf(notes)}`,
  // "Evidence: config, research/search.md, screenshots": short names with a file among them, and no web link.
  String.raw`(?:evidence|sources?):(?!.*://)(?=.*?${notes})(?:\s*(?:and\s+)?[^\s,]+(?:\s+[^\s,]+){0,3}\s*(?:,|$))+`,
  // "Asset sources are in …", "Exact values live in config.yaml (`palette`, `fonts`)": it only says where something is kept.
  String.raw`(?:[\p{L}\d'’,&-]+\s+){1,8}(?:is|are|lives?)(?:\s+${saved})?\s+in\s+${listOf(notes)}(?:\s+\((?:\x60[^\x60]*\x60[\s,]*)+\))?`,
  // … and what follows that: "this document refers to them by role".
  String.raw`this\s+(?:document|file|guide)\s+refers\s+to\s+(?:them|these|values)\s+by\s+\w+`,
].map((shape) => new RegExp(`^${shape}$`, "iu"));
/** "the market research in research/market.md": the words before say what it is, so only "in …" goes. */
const where = new RegExp(String.raw`(?<!\b(?:is|are|was|were|be|been|lives?|${saved}))(?:\s+${saved})?\s+in\s+${listOf(notes)}(?=[\s.,;:!?)]|$)`, "giu");

/** "Sources: https://…, research/market.md": a person can open the link, so only the file goes. */
const sources = /^\s*(?:evidence|sources?|examples?)\s*:.*:\/\//i;
const among = new RegExp(String.raw`\s*,\s*(?:and\s+)?${listOf(notes)}(?=\s*(?:,|$))`, "giu");
const onlyFiles = new RegExp(`^${listOf(notes)}$`, "iu");

const bracket = /\s*(?<!\])\(((?:[^()]|\]\([^()\s]*\))*)\)/g;
const between = /(\s*[;,]\s*(?:and\s+)?|\s+and\s+)/;
const ends = /((?<!\b(?:e\.g|i\.e|vs|etc))[.;!?](?:\s+|$)|\s+[—–]\s+)/;

type Instead = (files: string[]) => string;
const filesIn = (text: string) => text.match(new RegExp(any, "g")) ?? [];

/** "(0 winners; see research/own/creatives.md)" → "(0 winners)", and a bracket with only files goes as a whole. */
function withoutBrackets(text: string, instead: Instead) {
  return text.replace(bracket, (whole, inside: string) => {
    let left = "";
    let dropped = false;
    // Every second piece is the mark between two parts; one that stays keeps the mark before it.
    inside.split(between).forEach((part, index, pieces) => {
      if (index % 2) return;
      if (inBracket.test(part.trim())) dropped = true;
      else left += (left && pieces[index - 1]) + part;
    });
    if (!dropped) return whole;
    return left.trim() ? whole.slice(0, whole.indexOf("(")) + `(${left.trim()})` : instead(filesIn(inside));
  });
}

/** "found; see research/channels.md." → "found.", "See research/channels.md." → nothing, "… in research/market.md" → "…". */
function withoutClauses(text: string, instead: Instead) {
  const [, mark, body] = /^(\s*(?:(?:[-*+]|\d+[.)]|#{1,6}|>)\s+)*)(.*)$/.exec(text) ?? ["", "", text];
  const shown: { words: string; end: string }[] = [];
  body.split(ends).forEach((clause, index, pieces) => {
    if (index % 2) return;
    const end = pieces[index + 1] ?? "";
    const plain = clause.replaceAll("**", "").trim();
    // "…; research/market.md" after other words points to it too; on its own, a file may be what a table is about.
    if (!clauses.some((shape) => shape.test(plain)) && !(shown.length && onlyFiles.test(plain))) {
      return shown.push({ words: (sources.test(plain) ? clause.replace(among, "") : clause).replace(where, ""), end });
    }
    const last = shown.at(-1);
    // The clause's own full stop now ends the words it followed.
    if (last && !/[.!?]/.test(last.end)) last.end = end;
    const words = instead(filesIn(plain));
    if (words) shown.push({ words, end: "" });
  });
  return mark + shown.map(({ words, end }) => words + end).join("");
}

/** "- **Examples:** `screenshots/home.png`; post `DhF` in `posts/index.yaml`": without files and codes, a few words are left. */
function onlyExamples(line: string) {
  const list = /^\s*(?:[-*+]\s+)?(?:\*\*)?(?:examples?|evidence|sources?|records?)\s*:(.*)$/i.exec(line)?.[1] ?? "";
  if (!filesIn(list).length || list.includes("://")) return false;
  return (list.replace(new RegExp(any, "g"), "").replace(/`[^`]*`/g, "").match(/[\p{L}\d]+/gu) ?? []).length <= 12;
}

/**
 * The text without its notes about files, as Markdown still. `instead` may put something in a dropped note's place,
 * given the files it named, such as a link to that research.
 */
export function withoutFileNotes(text: string, instead: Instead = () => ""): string {
  if (!filesIn(text).length) return text;
  return text.split("\n").flatMap((line) => {
    if (onlyExamples(line)) return [];
    // A table's cells are read one by one.
    const shown = line.split("|").map((cell) => withoutClauses(withoutBrackets(cell, instead), instead)).join("|");
    if (shown === line) return line;
    // A line that held nothing but a note goes with it.
    return /[\p{L}\d]/u.test(shown) ? shown.trimEnd() : [];
  }).join("\n");
}
