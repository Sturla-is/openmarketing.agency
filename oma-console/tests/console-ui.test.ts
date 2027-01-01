/** Checks native link and form semantics after adopting the shared console controls. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { HermesPrompt } from "../components/chat/hermes-prompt";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";

test("a button styled as a link renders one native navigation target", () => {
  const markup = renderToStaticMarkup(
    createElement(Button, { asChild: true, variant: "outline" },
      createElement("a", { href: "/playbooks", "aria-current": "page" }, "Playbooks"),
    ),
  );

  assert.match(markup, /^<a /);
  assert.match(markup, /data-slot="button"/);
  assert.match(markup, /href="\/playbooks"/);
  assert.match(markup, /aria-current="page"/);
  assert.doesNotMatch(markup, /<button/);
});

test("console form controls preserve validation and submitter attributes", () => {
  const markup = renderToStaticMarkup(
    createElement("form", null,
      createElement(Input, { name: "cpu", type: "number", min: 1, max: 8, required: true }),
      createElement(Button, { type: "submit", name: "action", value: "provision", disabled: true }, "Retry"),
    ),
  );

  assert.match(markup, /<input[^>]*data-slot="input"/);
  assert.match(markup, /<input[^>]*name="cpu"/);
  assert.match(markup, /<input[^>]*required=""/);
  assert.match(markup, /<input[^>]*min="1"/);
  assert.match(markup, /<input[^>]*max="8"/);
  assert.match(markup, /<button[^>]*name="action"/);
  assert.match(markup, /<button[^>]*value="provision"/);
  assert.match(markup, /<button[^>]*disabled=""/);
});

test("chat options render native radios and checkboxes without text-field styles", () => {
  for (const multiSelect of [false, true]) {
    const markup = renderToStaticMarkup(createElement(HermesPrompt, {
      prompt: { id: "ask-1", generation: 1, kind: "clarify", question: "What should the campaign drive?",
        choices: ["Waitlist sign-ups", "Organic traffic"], multiSelect },
      onAnswer: async () => undefined,
    }));

    const controls = markup.match(/<input[^>]*name="choice"[^>]*>/g) ?? [];
    const type = multiSelect ? "checkbox" : "radio";
    assert.equal(controls.length, multiSelect ? 2 : 3);
    for (const control of controls) {
      assert.ok(control.includes(`type="${type}"`));
      assert.doesNotMatch(control, /data-slot="input"/);
    }
    assert.ok(controls[0].includes('value="0"'));
    assert.ok(controls[1].includes('value="1"'));
    if (!multiSelect) assert.ok(controls[2].includes('value="other"'));
  }
});
