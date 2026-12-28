/** The Console asks in its own dialog before something that is hard to take back, and nothing is sent until it hears yes. */

import assert from "node:assert/strict";
import Module, { createRequire } from "node:module";
import { test } from "node:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const require = createRequire(import.meta.url);
const React = require("react") as typeof import("react");
const { createElement } = React;

const sent: Record<string, unknown>[] = [];
const actions = require.resolve("../app/actions/workspace.ts");
const stub = new Module(actions);
stub.exports = { updateCampaignPublicationAction: async (_campaign: string, _id: string, _state: object, form: FormData) => {
  sent.push(Object.fromEntries(form));
  return { message: "Done." };
} };
stub.loaded = true;
require.cache[actions] = stub;

const { ConfirmDialog, confirmAction } = require("../components/design-system") as typeof import("../components/design-system");
const { currentQuestion, watchQuestion } = require("../components/design-system/confirm-action.ts") as
  typeof import("../components/design-system/confirm-action");
const { UndoApproval } = require("../app/(console)/(workspace)/approvals/undo-approval.tsx") as
  typeof import("../app/(console)/(workspace)/approvals/undo-approval");
const { DeletePublication } = require("../app/(console)/(workspace)/approvals/delete-publication.tsx") as
  typeof import("../app/(console)/(workspace)/approvals/delete-publication");

type Drawn = { type: unknown; props: Record<string, unknown> };
type Create = (type: unknown, props: Record<string, unknown>, key?: unknown) => unknown;
const runtime = require("react/jsx-runtime") as Record<"jsx" | "jsxs", Create>;

/** Every element `element` creates, with its props. The dialog is drawn into the page's body, so its markup isn't enough. */
function drawn(element: ReactElement) {
  const found: Drawn[] = [];
  const { jsx, jsxs } = runtime;
  const watch = (create: Create): Create => (type, props, key) => { found.push({ type, props }); return create(type, props, key); };
  const react = React as unknown as Record<string, unknown>;
  const { useSyncExternalStore, useTransition } = react;
  const page = globalThis as { document?: unknown };
  Object.assign(runtime, { jsx: watch(jsx), jsxs: watch(jsxs) });
  // On a server nobody has asked yet and nothing can be sent; here both work as they do in the browser.
  Object.assign(react, { useSyncExternalStore: (_watch: unknown, read: () => unknown) => read(),
    useTransition: () => [false, (run: () => void) => run()] });
  page.document = { activeElement: null };
  try {
    renderToStaticMarkup(element);
  } finally {
    Object.assign(runtime, { jsx, jsxs });
    Object.assign(react, { useSyncExternalStore, useTransition });
    delete page.document;
  }
  return found;
}
const words = (children: unknown): string => [children].flat(9).filter((part) => typeof part === "string").join("");
const press = (found: Drawn[], label: string) => {
  const button = found.find(({ props }) => typeof props.onClick === "function" && words(props.children) === label);
  assert.ok(button, `no “${label}” button`);
  (button.props.onClick as () => void)();
};
/** Lets what waits on an answer go on. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("a question resolves to what the person chose, and a newer one takes the place of an unanswered one", async () => {
  const stop = watchQuestion(() => {});
  const revoke = confirmAction({ title: "Revoke “Laptop”?", yes: "Revoke key" });
  currentQuestion()!.answer(true);
  assert.equal(await revoke, true);
  assert.equal(currentQuestion(), undefined);

  const first = confirmAction({ title: "First?", yes: "Go" });
  const early = currentQuestion()!;
  const second = confirmAction({ title: "Second?", yes: "Go" });
  assert.equal(await first, false);
  early.answer(true);
  assert.equal(currentQuestion()?.title, "Second?", "a late answer to the first leaves the second open");
  currentQuestion()!.answer(false);
  assert.equal(await second, false);
  stop();
  assert.equal(await confirmAction({ title: "Nobody is shown this", yes: "Go" }), false);
});

test("the dialog says what will happen, names both buttons and is announced as an alert", async () => {
  const stop = watchQuestion(() => {});
  assert.deepEqual(drawn(createElement(ConfirmDialog)).filter(({ props }) => props.role === "alertdialog"), [], "nothing is asked");
  const answer = confirmAction({ title: "Revoke “Laptop”?", about: "Clients using it stop working at once.", yes: "Revoke key", danger: true });
  const found = drawn(createElement(ConfirmDialog));
  assert.ok(found.some(({ props }) => props.role === "alertdialog"));
  assert.ok(found.some(({ type, props }) => type === "h2" && words(props.children) === "Revoke “Laptop”?"));
  assert.ok(found.some(({ props }) => words(props.children) === "Clients using it stop working at once."));
  assert.deepEqual(found.filter(({ props }) => props.size === "control").map(({ props }) => [words(props.children), props.tone]),
    [["Cancel", undefined], ["Revoke key", "coral"]]);
  press(found, "Revoke key");
  assert.equal(await answer, true);
  stop();
});

test("Undo approval and Cancel ask first, and send only after a yes", async () => {
  const stop = watchQuestion(() => {});
  const done: string[] = [];
  const undo = () => press(drawn(createElement(UndoApproval, { campaignId: "demo", id: "a".repeat(32), revision: 2, scheduleVersion: 3,
    onDone: (message) => done.push(message) })), "Undo approval");
  undo();
  assert.equal(currentQuestion()?.title, "Undo the approval?");
  press(drawn(createElement(ConfirmDialog)), "Cancel");
  await settle();
  assert.deepEqual([sent, done], [[], []]);
  undo();
  press(drawn(createElement(ConfirmDialog)), "Undo approval");
  await settle();
  assert.deepEqual([sent, done], [[{ operation: "unapprove", revision: "2", schedule_version: "3" }], ["Done."]]);
  sent.length = 0;

  const cancel = () => press(drawn(createElement(DeletePublication, { campaignId: "demo", onDone: (message) => done.push(message), onError() {},
    publication: { id: "a".repeat(32), revision: 2, status: "approved", deliveryState: "held" } })), "Cancel");
  cancel();
  // "Cancel" would read as cancelling the post, so the way out is "Keep it".
  const asked = drawn(createElement(ConfirmDialog)).filter(({ props }) => props.size === "control").map(({ props }) => words(props.children));
  assert.deepEqual(asked, ["Keep it", "Cancel post"]);
  press(drawn(createElement(ConfirmDialog)), "Keep it");
  await settle();
  assert.deepEqual(sent, []);
  stop();
});
