/** The design system's list to choose from: what its search finds, where its keys go, and what its form gets. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { matching, optionFrom, optionStarting, sectionsOf, Select } from "../components/design-system/select";

const providers = [
  { value: "", label: "Default agent model" },
  { label: "Providers", options: [
    { value: "anthropic", label: "Anthropic", note: "API key or Claude subscription" },
    { value: "openai", label: "OpenAI" },
    { value: "mistral", label: "Mistral — Été" },
  ] },
  { label: "Your own providers", options: [] },
  { value: "other", label: "Other model ID…", pinned: true },
];
const found = (query: string) => matching(sectionsOf(providers), query).map(({ label, options }) => [label, ...options.map((option) => option.label)]);

test("a list is drawn in its groups, the options on their own and the one that stays, without empty groups", () => {
  assert.deepEqual(found(""), [[undefined, "Default agent model"], ["Providers", "Anthropic", "OpenAI", "Mistral — Été"], [undefined, "Other model ID…"]]);
  assert.deepEqual(sectionsOf([{ value: "a", label: "A" }, { value: "b", label: "B" }, { value: "c", label: "C", pinned: true }]).map(({ options }) => options.length), [2, 1]);
});

test("a search finds every word in any order, in the note too, whatever the case or accents", () => {
  assert.deepEqual(found("  CLAUDE anth "), [["Providers", "Anthropic"], [undefined, "Other model ID…"]]);
  assert.deepEqual(found("ete mistral"), [["Providers", "Mistral — Été"], [undefined, "Other model ID…"]]);
  assert.deepEqual(found("nothing like it"), [[undefined, "Other model ID…"]], "the pinned option stays");
});

test("the keys skip what can't be chosen and go round the ends", () => {
  const options = [{ value: "a", label: "Daily" }, { value: "b", label: "Delay", disabled: true }, { value: "c", label: "Monthly" }, { value: "d", label: "Every day", disabled: true }];
  assert.equal(optionFrom(options, 0, 1), 2);
  assert.equal(optionFrom(options, 2, 1), 0);
  assert.equal(optionFrom(options, 0, -1), 2);
  assert.equal(optionFrom(options, -1, 1), 0, "from the top");
  assert.equal(optionFrom(options, options.length, -1), 2, "from the bottom");
  assert.equal(optionFrom([options[1]], 0, 1), 0, "nothing to choose: it stays");
  assert.equal(optionFrom([], -1, 1), -1);
});

test("letters go to the option that starts with them", () => {
  const options = ["Minimal", "Low", "Medium", "High", "Max"].map((label) => ({ value: label, label }));
  assert.equal(optionStarting(options, 0, "m"), 2, "one letter goes on to the next");
  assert.equal(optionStarting(options, 4, "m"), 0, "and round");
  assert.equal(optionStarting(options, 2, "me"), 2, "more of the word stays");
  assert.equal(optionStarting(options, 2, "max"), 4);
  assert.equal(optionStarting(options, 1, "z"), 1);
  assert.equal(optionStarting(options, -1, "m"), 2);
});

test("the field shows its choice, and gives it to its form", () => {
  const options = [{ value: "", label: "All activity" }, { value: "worker", label: "Kanban workers" }];
  const html = renderToStaticMarkup(createElement(Select, { id: "category", name: "category", className: "ds-input", defaultValue: "worker", options, "aria-describedby": "hint" }));
  assert.match(html, /<button type="button" id="category" role="combobox" class="ds-select-field ds-input" aria-haspopup="listbox" aria-expanded="false" aria-controls="[^"]+" aria-describedby="hint">/);
  assert.match(html, /<span class="ds-select-value">Kanban workers<\/span><svg[^>]*aria-hidden="true"/);
  assert.match(html, /<select class="ds-select-form" aria-hidden="true" tabindex="-1" name="category"><option value="worker" selected="">Kanban workers<\/option><\/select>/);
  assert.doesNotMatch(html, /role="listbox"|All activity/, "the list is there only while it is open");
});

test("options that are still on their way: the field says so, and keeps the choice it knows with its picture", () => {
  const options = [{ value: "openrouter", label: "OpenRouter", icon: createElement("img", { src: "/openrouter.svg", alt: "" }) }];
  const draw = (value: string, loading?: string) => renderToStaticMarkup(createElement(Select, { "aria-label": "Provider", required: true, placeholder: "Choose a provider", loading, value, options }));
  const empty = draw("", "Loading providers…");
  assert.match(empty, /<button[^>]* aria-busy="true"[^>]*><span class="ds-select-value" data-empty="true">Loading providers…<\/span><svg[^>]* class="[^"]*spin"/);
  assert.match(empty, /<select[^>]* required=""><option value="" selected="">/, "its form still asks for one");
  assert.match(draw("openrouter", "Loading providers…"), /<span class="ds-select-icon"><img src="\/openrouter\.svg" alt=""\/><\/span><span class="ds-select-value">OpenRouter<\/span><svg[^>]* class="[^"]*spin"/);
  assert.doesNotMatch(draw("openrouter"), /aria-busy|spin/);
});

test("a field without a choice says so, and its form asks for one", () => {
  const options = [{ value: "a", label: "Sneaker Lab" }];
  const html = renderToStaticMarkup(createElement(Select, { "aria-label": "Post from", required: true, placeholder: "Choose an account", value: "", options }));
  assert.match(html, /aria-label="Post from"[^>]* aria-required="true"/);
  assert.match(html, /<span class="ds-select-value" data-empty="true">Choose an account<\/span>/);
  assert.match(html, /<select[^>]* required=""><option value="" selected=""><\/option><\/select>/);
  const plain = renderToStaticMarkup(createElement(Select, { "aria-label": "Agent", value: "a", options, disabled: true }));
  assert.match(plain, /<button[^>]* disabled="">/);
  assert.doesNotMatch(plain, /<select/, "outside a form there is nothing to send");
});
