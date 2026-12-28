/** Verifies which brand picture stands in for a listing's logo, and that a campaign finds its brand's. */

import assert from "node:assert/strict";
import { test } from "node:test";

import { brandMark, campaignBrandMarks } from "../components/brand/brand-assets";
import type { SavedBrand } from "../lib/server/agent/agent-workspace";

const asset = (id: string, category: "logos" | "icons" | "images", label: string, mediaType = "image/png") =>
  ({ id: id.repeat(32).slice(0, 32), category, label, file: `${label}.png`, sourceUrl: "", mediaType }) as NonNullable<SavedBrand["assetFiles"]>[number];
const brand = (assetFiles?: SavedBrand["assetFiles"], logos: Record<string, string> = {}) =>
  ({ id: "adlume", logos, assets: {}, assetFiles }) as unknown as SavedBrand;

test("a listing takes the brand's icon first, then its logo, and never one drawn for a dark background", () => {
  assert.equal(brandMark(brand([asset("a", "logos", "logo-white"), asset("b", "logos", "logo"), asset("c", "icons", "favicon")])),
    "/api/workspace/brands/adlume/assets/" + "c".repeat(32));
  assert.equal(brandMark(brand([asset("a", "logos", "logo-white"), asset("b", "logos", "wordmark")])),
    "/api/workspace/brands/adlume/assets/" + "b".repeat(32));
  // Only pictures stand in: a font, a reversed logo or a screenshot leaves the letter.
  assert.equal(brandMark(brand([asset("a", "logos", "reversed logo"), asset("d", "images", "hero")])), undefined);
  // An older agent lists logos by name only.
  assert.equal(brandMark(brand(undefined, { primary: "logo.png" })), "/api/workspace/brands/adlume/logos/primary");
});

test("the site's icon set never stands in for the logo: its symbols draw nothing, so the tile would be empty", () => {
  const saved = (id: string, category: "logos" | "icons", file: string, label = "") => ({ ...asset(id, category, label, file.endsWith(".svg") ? "image/svg+xml" : "image/png"), file });
  const logos = [saved("a", "logos", "logos/logo.png", "logo_raster"), saved("b", "logos", "logos/mark.svg", "mark")];
  for (const file of ["icons/icons.svg", "icons/ui-icons.svg", "icons/icon-set.svg", "icons/sprite.svg", "icons/symbols.svg"]) {
    assert.equal(brandMark(brand([saved("c", "icons", file), ...logos])), "/api/workspace/brands/adlume/assets/" + "b".repeat(32), `${file}: the mark, before the wide logo`);
  }
  assert.equal(brandMark(brand([saved("c", "icons", "icons/icons.svg")])), undefined, "with nothing else, the tile shows the name's first letter");
  assert.equal(brandMark(brand([saved("c", "icons", "icons/icon-1.svg"), ...logos])), "/api/workspace/brands/adlume/assets/" + "c".repeat(32), "one icon is still the first choice");
});

test("each campaign gets the mark of the brand its playbook is for", () => {
  const marks = campaignBrandMarks({
    campaigns: [{ id: "launch", playbookId: "p1" }, { id: "orphan", playbookId: "gone" }],
    playbooks: [{ id: "p1", brandId: "adlume" }],
    brands: [brand([asset("b", "logos", "logo")])],
  } as unknown as Parameters<typeof campaignBrandMarks>[0]);
  assert.deepEqual(marks, { launch: "/api/workspace/brands/adlume/assets/" + "b".repeat(32) });
});
