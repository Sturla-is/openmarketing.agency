/**
 * Lists the labels OMA's own source gives its controls, for `lib/shared/control-labels.json`. A click is counted with its
 * label only when the label is on this list, so a name, a post or anything else an owner wrote can't be. Runs before every
 * type check and build (`pretypecheck`), so what ships always matches the source.
 *
 * A label with something added at its end, such as `Copy ${name}`, is listed as "Copy …".
 */

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = fileURLToPath(new URL("..", import.meta.url));
const TARGET = join(root, "lib/shared/control-labels.json");
const LONGEST = 60;
// What is pressed or chosen, and what names the place it is in.
const CONTROL = /^(a|summary|label|option|Cushion|SearchField)$|(button|link|close|title|trigger)$/i;
const NAMING = new Set(["aria-label", "data-card", "label", "title"]);
// A constant that holds labels by its name: `runLabel`, `channelNames`, `tabs`.
const HOLDER = /(label|labels|names|titles|tabs|filters|options)$/i;
const ENTITIES = { amp: "&", gt: ">", lt: "<", nbsp: " ", rsquo: "’" };

const files = (directory) => readdirSync(join(root, directory), { recursive: true, encoding: "utf8" })
  .filter((name) => /\.tsx?$/.test(name)).map((name) => join(directory, name).replaceAll("\\", "/"))
  // Only the folders of server code: the pages under /server have controls of their own.
  .filter((name) => !/^(lib\/(server|db)|app\/api)\//.test(name));

const plain = (text) => text.replace(/&(\w+);/g, (whole, name) => ENTITIES[name] ?? whole).replace(/\s+/g, " ").trim();

export function controlLabels() {
  const labels = new Set();
  const add = (text, open = false) => {
    const label = plain(text);
    // At least one letter: a lone "×" or "·" says nothing.
    if (label.length <= LONGEST && /\p{L}/u.test(label)) labels.add(open ? `${label} …` : label);
  };
  /** Every fixed text an expression can end up as. */
  const read = (node) => {
    if (!node) return;
    if (ts.isJsxText(node) || ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) add(node.text);
    else if (ts.isTemplateExpression(node)) { if (/\s$/.test(node.head.text)) add(node.head.text, true); }
    else if (ts.isConditionalExpression(node)) { read(node.whenTrue); read(node.whenFalse); }
    else if (ts.isBinaryExpression(node)) { read(node.right); if (node.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken) read(node.left); }
    else if (ts.isParenthesizedExpression(node) || ts.isJsxExpression(node) || ts.isAsExpression(node)) read(node.expression);
    else if (ts.isJsxElement(node) || ts.isJsxFragment(node)) node.children.forEach(read);
  };
  const visit = (node) => {
    if (ts.isJsxElement(node) && CONTROL.test(node.openingElement.tagName.getText())) node.children.forEach(read);
    if (ts.isJsxAttribute(node) && NAMING.has(node.name.getText())) read(node.initializer);
    if (ts.isPropertyAssignment(node) && NAMING.has(node.name.getText().replaceAll('"', ""))) read(node.initializer);
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && HOLDER.test(node.name.text)) {
      let value = node.initializer;
      while (value && (ts.isAsExpression(value) || ts.isSatisfiesExpression(value) || ts.isParenthesizedExpression(value))) value = value.expression;
      if (value && ts.isObjectLiteralExpression(value)) value.properties.forEach((item) => { if (ts.isPropertyAssignment(item)) read(item.initializer); });
      else read(value);
    }
    // A pair of an ID and its label, as tabs and filters are often written: `["posts", "Posts"]`.
    if (ts.isArrayLiteralExpression(node) && node.elements.length > 1 && node.elements.slice(0, 2).every(ts.isStringLiteral)
      && /^[a-z][a-zA-Z-]*$/.test(node.elements[0].text)) add(node.elements[1].text);
    ts.forEachChild(node, visit);
  };
  for (const file of ["app", "components", "lib"].flatMap(files)) {
    visit(ts.createSourceFile(file, readFileSync(join(root, file), "utf8"), ts.ScriptTarget.Latest, true));
  }
  return [...labels].sort();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) writeFileSync(TARGET, JSON.stringify(controlLabels(), null, 1) + "\n");
