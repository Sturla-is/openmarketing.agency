/** Every model provider the agent can offer has its logo, from the files that are credited. */

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { ProviderLogo } from "../components/settings/provider-logo";
import { providerLogo } from "../components/settings/provider-logos";

const agent = new URL("../../oma-agent/", import.meta.url), folder = new URL("../public/design-system/logos/providers/", import.meta.url);
const files = readdirSync(folder).filter((file) => file.endsWith(".svg"));

/** The providers by ID: the agent's own list, and those its plugins add. */
function offered() {
  const source = readFileSync(new URL("hermes_cli/models_catalog_static.py", agent), "utf8");
  const own = source.slice(source.indexOf("CANONICAL_PROVIDERS: list[ProviderEntry]")).split("\n)]")[0];
  const plugins = readdirSync(new URL("plugins/model-providers/", agent), { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith("__init__.py"))
    .flatMap((file) => [...readFileSync(new URL(`plugins/model-providers/${file}`, agent), "utf8").matchAll(/^\s+name="([a-z0-9-]+)",/gm)]);
  return new Set([...own.matchAll(/^\s+\("([a-z0-9-]+)", "|\), \("([a-z0-9-]+)", "/gm), ...plugins].map(([, one, other]) => one ?? other));
}

test("every provider has a logo, but for the two without one to use and what is no company", () => {
  const ids = offered();
  for (const id of ["nous", "xai", "openrouter", "deepinfra", "minimax-cn"]) assert.ok(ids.has(id), id);
  assert.deepEqual([...ids].filter((id) => !providerLogo(id)).sort(), ["actual", "custom", "moa", "router"],
    "a provider without its logo: add the file to public/design-system/logos/providers, with its line in CREDITS.md, and its ID to provider-logos.ts");
  for (const id of ["gemini", "google-ai-ultra"]) assert.ok(providerLogo(id), `${id}, from the agent's Google add-on`);
});

test("each logo is a plain drawing, in use, and credited", () => {
  const credits = readFileSync(new URL("CREDITS.md", folder), "utf8");
  const used = readFileSync(new URL("../components/settings/provider-logos.ts", import.meta.url), "utf8");
  for (const file of files) {
    const drawing = readFileSync(new URL(file, folder), "utf8");
    assert.match(drawing, /^<svg [^>]*viewBox="0 0 24 24"/, file);
    assert.doesNotMatch(drawing, /<(?:script|foreignObject|image|use|a|style)\b|\son\w+=|href=|url\((?!#)/i, file);
    assert.ok(credits.includes(`| ${file} |`), `${file} is not in CREDITS.md`);
    assert.ok(used.includes(`"${file.replace(".svg", "")}"`), `${file} is not in use`);
  }
  for (const [, name] of used.matchAll(/: "([a-z-]+)",$/gm)) assert.ok(files.includes(`${name}.svg`), name);
});

test("a provider without a logo shows its letter, and the owner's own endpoint a plug", () => {
  const draw = (props: Parameters<typeof ProviderLogo>[0]) => renderToStaticMarkup(createElement(ProviderLogo, props));
  assert.match(draw({ id: "openai-codex", name: "ChatGPT or Codex Subscription" }), /<img src="\/design-system\/logos\/providers\/openai\.svg" alt="" width="18" height="18"\/>$/);
  assert.equal(draw({ id: "router", name: "Ramp Router" }), '<span class="provider-letter" aria-hidden="true">R</span>');
  assert.match(draw({ id: "custom:office", name: "Office server", own: true }), /^<svg[^>]* class="lucide lucide-plug"/);
  assert.equal(draw({ id: "constructor", name: " new one" }), '<span class="provider-letter" aria-hidden="true">N</span>');
});
