/** Verifies how a brand's look reads to a person: its colours' names, its fonts, and agents' mentions of what they saved. */

import assert from "node:assert/strict";
import { test } from "node:test";

import { brandColors, brandFonts, brandLook, inBrandWords, layoutInBrandWords } from "../lib/brand/brand-look";
import { assetName, documentName } from "../lib/brand/brand-words";
import type { SavedBrand } from "../lib/server/agent/agent-workspace";

const file = (id: string, category: string, path: string, mediaType: string, label = "") =>
  ({ id: id.repeat(32), category, file: path, label, mediaType, sourceUrl: "" });
const brand = {
  id: "fernway",
  palette: { "accent-soft": "#F4EBDD", ink: "#14232e", page: "#FFFFFF", primary: "#2F5D50", surface: "#F7F5F1", note: "green" },
  assetFiles: [
    file("1", "logos", "logos/mark.svg", "image/svg+xml", "mark"), file("2", "backgrounds", "backgrounds/hill-road.webp", "image/webp"),
    file("3", "fonts", "fonts/dm-sans.ttf", "font/ttf"), file("4", "fonts", "fonts/dm-sans-italic.ttf", "font/ttf"),
    file("5", "fonts", "fonts/OFL.txt", "application/octet-stream"),
  ],
} as unknown as SavedBrand;
const look = brandLook(brand);
const reads = (text: string, shown: string) => assert.equal(inBrandWords(text, look), shown);

test("a colour is named by what it is for, the known ones first; other keys read as words", () => {
  assert.deepEqual(brandColors(brand.palette).map(({ name, hex }) => name + " " + hex), [
    "Page background #FFFFFF", "Cards #F7F5F1", "Text #14232E", "Buttons #2F5D50", "Accent soft #F4EBDD",
  ]);
  assert.deepEqual(brandColors({ ink: "#222222", text: "#111111", mark: "#333333", logo: "#444444", Page_BG: "#ffffff" }).map(({ name, hex }) => name + " " + hex),
    ["Page background #FFFFFF", "Text #111111", "Logo #444444", "Ink #222222", "Mark #333333"], "no two colours share a name");
  assert.deepEqual(brandFonts(brand), [{ name: "DM Sans", url: `/api/workspace/brands/fernway/assets/${"3".repeat(32)}` }]);
});

test("a colour's key reads as its value in a sentence, and as its name in a list or a table", () => {
  reads("Bold type in `palette.ink`, on `palette.page`/`palette.surface`; keep ink/primary on page/surface.",
    "Bold type in #14232E, on #FFFFFF/#F7F5F1; keep #14232E/#2F5D50 on #FFFFFF/#F7F5F1.");
  reads("A light accent (`accent-soft`) on `palette.night-sky`.", "A light accent (#F4EBDD) on night sky.");
  reads("| Role | Where |\n| --- | --- |\n| `palette.page` | Every page |\n| palette.night-sky | The footer |",
    "| Role | Where |\n| --- | --- |\n| Page background | Every page |\n| Night sky | The footer |");
  reads("- **page**: Behind everything\n- **surface**: Behind a group\n- **ink**: Type\n- **hover**: A pressed button",
    "- **Page background**: Behind everything\n- **Cards**: Behind a group\n- **Text**: Type\n- **Hover**: A pressed button");
  // On its own such a word is just a word.
  for (const text of ["- **page**: 12 of them", "Write in ink on the page.", "Open `/page/ink` first.", "See https://fernway.example/page/ink now."]) reads(text, text);
  assert.equal(inBrandWords("page", look), "page");
});

test("a file's path, a folder and a saved section read as what they are", () => {
  reads("`logos.mark` stands left. Set the name beside logos/mark.svg, never on `backgrounds/hill-road.webp`.",
    "The mark logo stands left. Set the name beside “Mark”, never on “Hill road”.");
  reads("Use the `logos.mark` in `fonts.display`.", "Use the mark logo in the display font.");
  reads("| `images/spring-box.png` | The box |", "| Spring box | The box |");
  reads("Roles from `palette` and where they appear; no colours outside `palette` or the two `fonts` files. From the `research/own/` records.",
    "The brand’s colours and where they appear; no colours outside the brand’s colours or the two font files. From the records.");
  reads("See [the home page](screenshots/home.png), then logos/mark.svg.", "See [the home page](screenshots/home.png), then “Mark”.");
  // A folder that isn't one of OMA's own may be part of the brand's website; where one is the point, its name stays.
  for (const text of ["Every post lives under `blog/` on the site.", "Keep the `docs/api/` pages.", "All of them are in `logos/`."]) reads(text, text);
  for (const text of ["Icons come from `icons.svg`.", "Load it from https://fonts.fernway.example/images/box.png today.", "Open `/images`."]) reads(text, text);
});

test("a saved layout reads the same way, and its own settings stay", () => {
  const layout = `root = Stack([roles, note], "column", "page")
roles = Table([Col("Role", ["page", "surface", "ink"]), Col("Where", ["Every page", "A group", "Type"])])
note = TextContent("Buttons use \`palette.primary\`.", "surface")`;
  assert.equal(layoutInBrandWords(layout, look), `root = Stack([roles, note], "column", "page")
roles = Table([Col("Role", ["Page background", "Cards", "Text"]), Col("Where", ["Every page", "A group", "Type"])])
note = TextContent("Buttons use #2F5D50.", "surface")`);
  const pages = `root = Table([Col("Kind", ["page", "post", "page"]), Col("Count", ["12", "4", "2"])])`;
  assert.equal(layoutInBrandWords(pages, look), pages, "one such word in a table is no colour");
});

test("saved files and research documents have names a person reads", () => {
  assert.equal(assetName({ label: "", file: "screens/faq-desktop.png" }), "FAQ desktop");
  assert.equal(assetName({ label: "fernway_mark", file: "logos/1.svg" }), "Fernway mark", "its own label first");
  assert.equal(documentName("Internal documentation"), "All help pages");
  assert.equal(documentName("free-tools"), "Free tools");
});
