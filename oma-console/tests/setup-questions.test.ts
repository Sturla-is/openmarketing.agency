/** The questions after a campaign was picked: what is asked, what a press does, and how the owner sees them. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { QuestionsStep } from "../app/onboarding/plan/questions-step";
import { askedQuestions, givenAnswers, openingAnswers, pressOption, type SetupAnswers, type SetupQuestion } from "../lib/onboarding/setup-questions";

const option = (id: string, tool = true, alone = false) => ({ id, label: id.toUpperCase(), tool, alone });
const video: SetupQuestion = { id: "video", ask: "Which video tool?", multiple: true, suggested: [], options: [option("kling"), option("fal"), option("none", false, true)] };
const limit: SetupQuestion = { id: "limit", ask: "How much?", multiple: false, after: "video", suggested: [], options: [option("low", false), option("high", false)] };
const questions = [video, limit];

test("a press picks an option, and pressing it again leaves the question open", () => {
  const press = (question: SetupQuestion, ...keys: string[]) => keys.reduce((answers: SetupAnswers, key) => pressOption(question, answers, key), {});
  assert.deepEqual(press(video, "kling", "fal"), { video: ["kling", "fal"] });
  assert.deepEqual(press(video, "kling", "fal", "none"), { video: ["none"] }, "None excludes the others");
  assert.deepEqual(press(video, "none", "fal"), { video: ["fal"] }, "and they exclude it");
  assert.deepEqual(press(limit, "low", "high"), { limit: ["high"] });
  assert.deepEqual(press(limit, "low", "low"), { limit: [] });
});

test("the limit is asked and sent only with a tool to spend it on", () => {
  const ids = (answers: SetupAnswers) => askedQuestions(questions, answers).map(({ id }) => id);
  assert.deepEqual([ids({}), ids({ video: ["none"] }), ids({ video: ["kling"] })], [["video"], ["video"], ["video", "limit"]]);
  assert.deepEqual(givenAnswers(questions, { video: ["none"], limit: ["low"] }), { video: ["none"] });
  assert.deepEqual(givenAnswers(questions, { video: [] }), {});
});

test("the research picks ahead until the owner answered, also when they left all open", () => {
  const known = [{ ...video, suggested: ["fal"] }, limit];
  assert.deepEqual(openingAnswers({ questions: known }), { video: ["fal"] });
  assert.deepEqual(openingAnswers({ questions: known, answers: {} }), {});
  assert.deepEqual(openingAnswers({}), {});
});

test("the owner sees what they picked, and afterwards only what they answered", () => {
  const show = (answers: SetupAnswers, done = false) => renderToStaticMarkup(createElement(QuestionsStep, { questions, answers, done, onChange: () => {} }));
  const open = show({ video: ["kling"] });
  assert.match(open, /aria-pressed="true"[^>]*>KLING</);
  assert.match(open, /aria-pressed="false"[^>]*>FAL</);
  assert.match(open, /Leave one open.*Which video tool\?.*Pick all that fit.*How much\?/);
  const done = show({ video: ["kling"] }, true);
  assert.doesNotMatch(done, /How much|Leave one open|Pick all/);
  assert.equal(done.match(/<button/g)?.length, done.match(/disabled=""/g)?.length);
  assert.doesNotMatch(show({}, true), /<button/);
});
