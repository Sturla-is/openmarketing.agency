/**
 * A brand's look in words a person reads. Agents save a colour under a short key ("ink") and write that key, or a file's
 * path, into what they say about the brand; here each colour gets a plain name, and such a mention the colour's value.
 */

import { fontName } from "@/lib/brand/brand-board";
import { assetLabel, assetName } from "@/lib/brand/brand-words";
import { withoutFileNotes } from "@/lib/brand/file-notes";
import { changeLayoutWords } from "@/lib/documents/layout-words";
import type { SavedBrand } from "@/lib/server/agent/agent-workspace";

/** What a colour is for, by the keys agents save it under, in the order a person looks for them. */
const uses: readonly (readonly [name: string, keys: RegExp])[] = [
  ["Page background", /^(?:page|background|bg|canvas|paper|page-(?:background|bg))$/],
  ["Cards", /^(?:surface|cards?|panel)$/],
  ["Text", /^(?:ink|text|foreground|fg|headings?|headlines?)$/],
  ["Body text", /^(?:body|body-text|text-body)$/],
  ["Buttons", /^(?:primary|buttons?|cta)$/],
  ["Links", /^links?$/],
  ["Borders", /^(?:borders?|lines?|hairline|dividers?|outline)$/],
  ["Logo", /^(?:mark|logo)$/],
];

export type BrandColor = { key: string; name: string; hex: string };

/** The palette's real colours in their saved order: an agent may have noted "blue" where a value belongs. */
export function savedColors(palette: Record<string, string>) {
  return Object.entries(palette).filter(([, hex]) => /^#[0-9a-f]{6}$/i.test(hex));
}

/** Those colours for a person: first the ones with a known use, then the rest under their own words. */
export function brandColors(palette: Record<string, string>): BrandColor[] {
  const left = new Map(savedColors(palette));
  const colors: BrandColor[] = [];
  const add = (key: string, name: string) => {
    colors.push({ key, name, hex: left.get(key)!.toUpperCase() });
    left.delete(key);
  };
  const plain = (words: string) => words.toLowerCase().replace(/s$/, "");
  for (const [name, keys] of uses) {
    const fitting = [...left.keys()].filter((key) => keys.test(key.toLowerCase().replaceAll(/[_ ]/g, "-")));
    // Of "ink" and "text", the one that already says it is "Text"; the other keeps its own word, so no two share a name.
    const best = fitting.find((key) => plain(assetLabel(key)) === plain(name)) ?? fitting[0];
    if (best) add(best, name);
  }
  for (const key of [...left.keys()]) add(key, assetLabel(key));
  return colors;
}

/** The brand's typefaces, each once, with the address of its file. */
export function brandFonts(brand: Pick<SavedBrand, "id" | "assetFiles">) {
  const fonts = new Map<string, string>();
  for (const { id, file: path, category, mediaType } of brand.assetFiles ?? []) {
    const name = fontName(path);
    if (category === "fonts" && mediaType.startsWith("font/") && name && !fonts.has(name)) {
      fonts.set(name, `/api/workspace/brands/${brand.id}/assets/${id}`);
    }
  }
  return [...fonts].map(([name, url]) => ({ name, url }));
}

/** What the words below need to know about a brand, small enough to send to the browser with a document. */
export type BrandLook = { colors: BrandColor[]; files: Record<string, string> };

export function brandLook(brand: Pick<SavedBrand, "palette" | "assetFiles">): BrandLook {
  return { colors: brandColors(brand.palette), files: Object.fromEntries((brand.assetFiles ?? []).map((asset) => [asset.file, assetName(asset)])) };
}

/** The folders a brand's files are saved in, each with the word for one of its files. */
const kinds = {
  logos: "logo", fonts: "font", icons: "icon", images: "picture", illustrations: "illustration", backgrounds: "background", screenshots: "screenshot",
};
type Kind = keyof typeof kinds;
const folder = Object.keys(kinds).join("|");
const key = String.raw`([a-z\d][\w-]*)`;
const color = String.raw`(?:palette|colou?rs?)\.${key}`;
const ending = "(?:png|jpe?g|webp|gif|svg|avif|ico|woff2?|ttf|otf)";
/** A folder OMA keeps what it knows of a brand in, as `code` before a word: "the `research/own/` records". */
const ownFolder = new RegExp(String.raw`\x60(?:research|design|${folder})(?:/[\w<>-]+)*/\x60\s+(?=\p{L})`, "gu");
const file = String.raw`((?:${folder})/[\w./-]*\.${ending})`;
const onlyColor = new RegExp(`^${color}$`, "i");
const onlyFile = new RegExp(`^${file}$`, "i");
/**
 * A mention as agents write it: as `code`, or bare where it is no piece of a web address or of a longer name, nor where
 * a link leads ("[the home page](screenshots/home.png)").
 */
const mentions = (pattern: string) => [
  new RegExp(`\\x60${pattern}\\x60`, "gi"), new RegExp(String.raw`(?<![\w/:.@\x60-]|\]\()${pattern}(?![\w/\x60-]|\.\w)`, "gi"),
];
const colorMentions = mentions(color);
const kindMentions = mentions(String.raw`(${folder})\.(?!${ending}\b)${key}`);
const fileMentions = mentions(file);
const kindName = new RegExp(String.raw`\x60(${folder})\x60(\s+files?\b)?`, "g");
/** A list item's name before its text: "- **page**: ", "- `palette.ink` — ". */
const listLabel = new RegExp(String.raw`^(\s*(?:[-*+]|\d+[.)])\s+(?:\*\*)?)\x60?(palette\.)?${key}\x60?(?=(?:\*\*)?\s*[:—–])`, "i");
/** After these, "the" would stand there twice. */
const determined = /\b(?:the|an?|its|our|your|their|this|that|same|each|every|no)\s+$/i;
/** How many of a brand's keys must stand together before "page" or "link" is a colour and not just a word. */
const together = 3;

/**
 * Agents' prose about the brand, as Markdown still, without their notes about files and with plain words for what they
 * saved. `inPalette`: the whole text is one of a list of colours, so a bare key is a colour too.
 */
export function inBrandWords(saved: string, { colors, files }: BrandLook, inPalette = false): string {
  const byKey = new Map(colors.map((entry) => [entry.key.toLowerCase(), entry]));
  const colorOf = (name: string) => byKey.get(name.toLowerCase());
  const fileOf = (path: string) => files[path] ?? assetName({ label: "", file: path });
  const text = withoutFileNotes(saved);

  /** A table's cell, or a whole text, that is nothing but one mention reads as the name of it. */
  const alone = (cell: string) => {
    const word = cell.trim().replaceAll(/^(?:\*\*)?`?|`?(?:\*\*)?$/g, "");
    const name = onlyColor.exec(word)?.[1] ?? (inPalette && colorOf(word) ? word : undefined);
    if (name) return colorOf(name)?.name ?? assetLabel(name);
    return onlyFile.test(word) ? fileOf(word) : undefined;
  };
  const whole = alone(text);
  if (whole) return whole;

  const lines = text.split("\n");
  const labels = lines.map((line) => listLabel.exec(line)?.[3].toLowerCase() ?? "");
  const isPalette = new Set(labels.filter((label) => byKey.has(label))).size >= together;
  return lines.map((line) => {
    let shown = line.trimStart().startsWith("|")
      ? line.split("|").map((cell) => { const name = alone(cell); return name ? ` ${name} ` : cell; }).join("|")
      : line.replace(listLabel, (label, mark: string, prefix: string | undefined, name: string) =>
        prefix || isPalette ? mark + (colorOf(name)?.name ?? assetLabel(name)) : label);
    shown = shown.replace(/\broles from `(palette|fonts)`/gi, (_, what) => `The brand’s ${what === "fonts" ? what : "colours"}`);
    for (const pattern of colorMentions) shown = shown.replace(pattern, (_, name: string) => colorOf(name)?.hex ?? assetLabel(name).toLowerCase());
    // "a light accent (`accent-sky`)", "ink/body on page/surface": in such a form a key is no other word.
    shown = shown.replace(/`([a-z\d]+(?:-[a-z\d]+)+)`/gi, (code, name: string) => colorOf(name)?.hex ?? code)
      .replace(/(?<![\w/:.@#-])([a-z][\w-]*)\/([a-z][\w-]*)(?![\w/-]|\.\w)/g, (pair, one: string, other: string) =>
        colorOf(one) && colorOf(other) ? `${colorOf(one)!.hex}/${colorOf(other)!.hex}` : pair);
    for (const pattern of kindMentions) shown = shown.replace(pattern, (_, kind: string, name: string, at: number, all: string) => {
      const words = `${assetLabel(name).toLowerCase()} ${kinds[kind.toLowerCase() as Kind]}`;
      const before = all.slice(0, at);
      if (determined.test(before)) return words;
      return (/(?:^|[.!?]\s+|^\s*(?:[-*+]|\d+[.)])\s+)$/.test(before) ? "The " : "the ") + words;
    });
    for (const pattern of fileMentions) shown = shown.replace(pattern, (_, path: string) => `“${fileOf(path)}”`);
    return shown.replaceAll("`palette`", "the brand’s colours")
      .replace(kindName, (_, kind: Kind, of = "") => (of ? kinds[kind] : kind) + of)
      // It says nothing to a person. Any other folder, such as `blog/`, may be one of the brand's own website.
      .replace(ownFolder, "");
  }).join("\n");
}

/** The same for a document's saved layout, whose lists and tables may hold the bare keys: `Col("Role", ["page", "ink"])`. */
export function layoutInBrandWords(source: string, look: BrandLook): string {
  const keys = new Set(look.colors.map((entry) => entry.key));
  const listed = new Set<string>();
  changeLayoutWords(source, (text, inList) => { if (inList && keys.has(text)) listed.add(text); return text; });
  return changeLayoutWords(source, (text, inList) => inBrandWords(text, look, inList && listed.size >= together));
}
