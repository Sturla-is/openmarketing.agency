/** Verifies the preview of SVG files: a picture as it is, a file of icons as rows of them, and nothing for an empty one. */

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

import { svgPreview } from "../lib/brand/icon-sheet";

const sheet = (symbols: string, root = `xmlns="http://www.w3.org/2000/svg" style="display:none"`) => `<svg ${root}>${symbols}</svg>`;
const plus = (id: string) => `<symbol id="${id}" viewBox="0 0 24 24"><path d="M5 12h14"/><path d="M12 5v14"/></symbol>`;
const uses = (svg = "") => [...svg.matchAll(/<use href="#([^"]+)" x="(\d+)" y="(\d+)"/g)].map(([, id, x, y]) => [id, Number(x), Number(y)]);

test("a file that draws something is shown as it is", () => {
  const logo = `<?xml version="1.0"?><svg viewBox="0 0 36 36"><defs><clipPath id="c"><path d="M0 0z"/></clipPath></defs><path d="M1 1h9z"/></svg>`;
  assert.equal(svgPreview(logo), logo);
  const used = sheet(`${plus("a")}<use href="#a"/>`);
  assert.equal(svgPreview(used), used, "a symbol the file draws itself");
  const empty = `<svg><defs/><rect width="4" height="4"/><defs></defs></svg>`;
  assert.equal(svgPreview(empty), empty);
});

test("a file of icons shows the first ones in rows, which it would not by itself", () => {
  const shown = svgPreview(sheet(["plus", "ArrowLeft", "x:close", "menu"].map(plus).join("")));
  assert.deepEqual(uses(shown), [["plus", 0, 0], ["ArrowLeft", 44, 0], ["x:close", 88, 0], ["menu", 0, 44]]);
  assert.match(shown!, /viewBox="0 0 112 68"/, "the picture ends where its icons do");
  assert.doesNotMatch(shown!, /display:none/, "the file's own root hides them");
  const many = uses(svgPreview(sheet(Array.from({ length: 90 }, (_, index) => plus("i" + index)).join(""))));
  assert.equal(many.length, 24);
  assert.deepEqual(many.at(-1), ["i23", 220, 132], "six to a row, four rows");
  assert.equal(uses(svgPreview(sheet(`<defs>${plus("inside")}</defs>`))).length, 1);
});

test("icons without colours are drawn as lines when their paths are open, and keep their own colours", () => {
  const root = (svg = "") => /^<svg[^>]*>/.exec(svg)?.[0] ?? "";
  assert.match(root(svgPreview(sheet(plus("a")))), /fill="none" stroke="currentColor" stroke-width="2"/);
  assert.match(root(svgPreview(sheet(`<symbol id="a" viewBox="0 0 48 48"><path d="M5 12h14"/></symbol>`))), /stroke-width="4"/);
  assert.doesNotMatch(root(svgPreview(sheet(`<symbol id="a" viewBox="0 0 24 24"><path d="M5 12h14v3z"/></symbol>`))), /stroke/, "a closed shape is filled");
  assert.doesNotMatch(root(svgPreview(sheet(`<symbol id="a"><path fill="#2f5d50" d="M5 12h14"/></symbol>`))), /stroke/);
});

test("a file with nothing to draw has no preview", () => {
  for (const svg of ["", "not an svg", "<svg></svg>", sheet("<defs><linearGradient id='g'/></defs>"), sheet("<symbol><path d='M0 0h1'/></symbol>")]) {
    assert.equal(svgPreview(svg), undefined, svg);
  }
});

test("a brand file's address draws an SVG only when asked for its preview, and always saves the file itself", async (t) => {
  const require = createRequire(import.meta.url);
  const route = require.resolve("../app/api/workspace/brands/[id]/assets/[asset]/route.ts");
  const stub = (file: string, exports: object) => {
    const path = require.resolve(file);
    const saved = require.cache[path];
    require.cache[path] = { id: path, filename: path, loaded: true, exports } as NodeJS.Module;
    t.after(() => { if (saved) require.cache[path] = saved; else delete require.cache[path]; });
  };
  let signedIn = true;
  const icons = sheet(plus("a"));
  const files: Record<string, { content: string; mediaType: string }> = {
    icons: { content: icons, mediaType: "image/svg+xml" }, empty: { content: sheet(""), mediaType: "image/svg+xml" },
    photo: { content: "not text", mediaType: "image/webp" },
  };
  const workspace = require("../lib/server/agent/agent-workspace") as object;
  stub("../lib/auth/dal.ts", { getSessionUser: async () => signedIn ? { id: "owner" } : null });
  stub("../lib/server/agent/agent-workspace.ts", { ...workspace, loadBrandAsset: async (_brand: string, asset: string) => files[asset]
    && { filename: asset, mediaType: files[asset].mediaType, content: Buffer.from(files[asset].content).toString("base64") } });
  delete require.cache[route];
  t.after(() => { delete require.cache[route]; });
  const { GET } = require(route) as typeof import("../app/api/workspace/brands/[id]/assets/[asset]/route");
  const ask = async (asset: string, query = "") => {
    const answer = await GET(new Request("http://oma.test/file" + query), { params: Promise.resolve({ id: "fernway", asset }) });
    return [answer.status, answer.headers.get("content-type"), await answer.text()];
  };
  assert.deepEqual(await ask("icons"), [200, "image/svg+xml", icons]);
  assert.deepEqual(await ask("icons", "?preview=1"), [200, "image/svg+xml", svgPreview(icons)]);
  assert.deepEqual(await ask("icons", "?preview=1&download=1"), [200, "application/octet-stream", icons]);
  assert.deepEqual(await ask("empty", "?preview=1"), [415, null, ""], "the card then says it can't be shown");
  assert.deepEqual(await ask("photo", "?preview=1"), [200, "image/webp", "not text"]);
  assert.equal((await ask("gone", "?preview=1"))[0], 404);
  signedIn = false;
  assert.equal((await ask("icons", "?preview=1"))[0], 401);
});
