import assert from "node:assert/strict";
import { test } from "node:test";

import { launchFormFields } from "../components/publications/launch-preview";
import { fieldCount, nameKey, submissionFields, submissionText } from "../lib/publications/submission-fields";

const hunt = {
  tagline: "Release notes your users read", description: "Demo turns changelogs into release notes.",
  pricing: "free_options", topics: ["Developer Tools", "Productivity"], thumbnail_url: "https://demo.example/logo.png",
  maker: true,
};

test("a launch is edited in its board's order, with its labels and limits, and only its text fields", () => {
  const fields = submissionFields("Demo", JSON.stringify(hunt), launchFormFields("product-hunt"));
  assert.ok(fields);
  assert.deepEqual(fields.map(({ key, kind }) => [key, kind]), [
    [nameKey, "line"], ["tagline", "line"], ["additional_links", "list"], ["twitter_handle", "line"], ["description", "long"],
    ["topics", "list"], ["thumbnail_url", "line"], ["gallery_urls", "list"], ["video_url", "line"], ["pricing", "choice"],
    ["first_comment", "long"], ["launch_date", "line"],
  ], "the maker flag isn't a field here");
  const name = fields[0];
  assert.equal(name.label, "Name of the launch");
  assert.deepEqual(name.limit, [1, 40]);
  assert.equal(fields.find(({ key }) => key === "topics")?.value, "Developer Tools\nProductivity");
  assert.deepEqual(fields.find(({ key }) => key === "pricing")?.options?.map(([value]) => value), ["free", "free_options", "payment_required"]);
  const tagline = fields.find(({ key }) => key === "tagline");
  assert.ok(tagline);
  assert.deepEqual(fieldCount(tagline, "x".repeat(61)), { used: 61, max: 60, bad: true });
  assert.deepEqual(fieldCount(tagline, " Short "), { used: 5, max: 60, bad: false });
});

test("edits go back as the same JSON: changed values, cleared fields left out, untouched fields as drafted", () => {
  const text = JSON.stringify(hunt);
  const fields = submissionFields("Demo", text, launchFormFields("product-hunt"));
  assert.ok(fields);
  const values = Object.fromEntries(fields.map(({ key, value }) => [key, value]));
  assert.equal(submissionText(text, fields, values), JSON.stringify(hunt), "nothing changed, nothing differs");
  const edited = JSON.parse(submissionText(text, fields, {
    ...values, tagline: "  Release notes people finish  ", topics: "Developer Tools\n\n  ", first_comment: "Hi, I'm the maker.",
    description: " ",
  }));
  assert.deepEqual(edited, {
    tagline: "Release notes people finish", pricing: "free_options", topics: ["Developer Tools"],
    thumbnail_url: "https://demo.example/logo.png", maker: true, first_comment: "Hi, I'm the maker.",
  });
});

test("a listing without a board form edits each text field it holds; plain-text copy is one block", () => {
  const copy = { tagline: "Release notes your users read", what_it_does: "It writes release notes.", category: 3, tags: ["dev"] };
  const fields = submissionFields("Demo", JSON.stringify(copy));
  assert.deepEqual(fields?.map(({ key, label, kind }) => [key, label, kind]), [
    [nameKey, "Name", "line"], ["tagline", "Tagline", "line"], ["what_it_does", "What it does", "long"], ["tags", "Tags", "list"],
  ]);
  assert.equal(submissionFields("Demo", "Approved description"), null);
});
