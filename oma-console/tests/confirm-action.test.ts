/** The Console asks in its own dialog before something that is hard to take back, and nothing is sent until it hears yes. */

import assert from "node:assert/strict";
import Module, { createRequire } from "node:module";
import { test } from "node:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { CampaignPublication } from "../lib/server/publications/agent-publications";

const require = createRequire(import.meta.url);
const React = require("react") as typeof import("react");
const { createElement } = React;

const sent: Record<string, unknown>[] = [];
for (const [path, exports] of Object.entries<Record<string, unknown>>({
  "../app/actions/workspace.ts": { updateAppLoginAction: async () => ({}),
    updateCampaignPublicationAction: async (_campaign: string, _id: string, _state: object, form: FormData) => {
      sent.push(Object.fromEntries(form));
      return { message: "Done." };
    } },
  "../app/actions/tasks.ts": { answerBlockedTask: async () => ({}) },
  "../app/actions/chat.ts": { sendChatMessage: async () => ({ ok: true }) },
})) {
  const file = require.resolve(path);
  const stub = new Module(file);
  stub.exports = exports;
  stub.loaded = true;
  require.cache[file] = stub;
}

const { ConfirmDialog, confirmAction } = require("../components/design-system") as typeof import("../components/design-system");
const { currentQuestion, watchQuestion } = require("../components/design-system/confirm-action.ts") as
  typeof import("../components/design-system/confirm-action");
const { UndoApproval } = require("../app/(console)/(workspace)/approvals/undo-approval.tsx") as
  typeof import("../app/(console)/(workspace)/approvals/undo-approval");
const { DeletePublication } = require("../app/(console)/(workspace)/approvals/delete-publication.tsx") as
  typeof import("../app/(console)/(workspace)/approvals/delete-publication");
const { DraftReview } = require("../app/(console)/(workspace)/approvals/draft-review.tsx") as
  typeof import("../app/(console)/(workspace)/approvals/draft-review");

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

test("a draft goes out before its time only once the person said yes to where it goes", async () => {
  const stop = watchQuestion(() => {});
  const minutes = (count: number) => new Date(Date.now() + count * 60_000).toISOString();
  const draft: CampaignPublication = {
    id: "a".repeat(32), revision: 2, status: "pending_approval", platform: "linkedin", kind: "post", awaitingPublisher: false,
    createdAt: minutes(-600), account: { id: "acct", displayName: "Brand", handle: "brand", avatar: "" }, accountChoice: null, accountOptions: [],
    content: { text: "We just shipped.", media: [] }, target: null, approval: null, result: null, answers: null, rationale: "", checks: [],
    author: "", scheduledAt: minutes(3 * 24 * 60), scheduleVersion: 3, scheduleEditable: true, scheduledHold: false, canPostNow: true,
  };
  const approval = { approvedBy: "operator", approvedAt: minutes(-60), source: "human" as const };
  const done: string[] = [];
  const open = (item: CampaignPublication) => drawn(createElement(DraftReview, { entry: { campaignId: "demo", campaignName: "Demo", publication: item },
    head: null, asked: false, onDone: (message: string) => { done.push(message); } }));
  const how = { revision: "2", schedule_version: "3" };
  for (const [item, button] of [
    [draft, "Approve and post now"],
    [{ ...draft, status: "approved", approval }, "Post now"],
  ] satisfies Array<[CampaignPublication, string]>) {
    press(open(item), button);
    assert.equal(currentQuestion()?.title, "Post this on LinkedIn now?");
    assert.match(currentQuestion()?.about ?? "", /^It goes out right away instead of on /);
    press(drawn(createElement(ConfirmDialog)), "Cancel");
    await settle();
    assert.deepEqual([sent, done], [[], []], "nothing is sent without a yes");
    press(open(item), button);
    press(drawn(createElement(ConfirmDialog)), "Post now");
    await settle();
    assert.deepEqual(sent, [{ ...how, status: item.status, operation: "post-now" }]);
    assert.deepEqual(done, ["Approved. The publisher posts it in a few minutes."]);
    sent.length = done.length = 0;
  }
  // Approving it for its own time sends nothing out yet, so it asks nothing.
  const approve = open(draft).find(({ props }) => typeof props.onClick === "function" && /^Approve and post (?!now)/.test(words(props.children)));
  (approve?.props.onClick as () => void)();
  assert.equal(currentQuestion(), undefined);
  await settle();
  assert.deepEqual(sent, [{ ...how, status: "pending_approval", operation: "approve" }]);
  sent.length = done.length = 0;
  // Nor does one whose time has passed, as most replies' has: its main button says "now", and there is no time to skip.
  for (const [late, button, operation] of [
    [-5, "Approve and post now", "approve"],
    // OMA refuses to approve it as it is more than a quarter of an hour late.
    [-60, "Post now", "post-now"],
  ] as const) {
    press(open({ ...draft, scheduledAt: minutes(late) }), button);
    assert.equal(currentQuestion(), undefined);
    await settle();
    assert.deepEqual(sent, [{ ...how, status: "pending_approval", operation }]);
    sent.length = done.length = 0;
  }
  // Only an approval says which account posts it, and OMA would refuse one this late: first a new time.
  const unsure = open({ ...draft, scheduledAt: minutes(-60), canPostNow: false, accountChoice: "choose",
    accountOptions: [{ id: "b", displayName: "Brand", handle: "brand", avatar: "" }] });
  assert.deepEqual(unsure.filter(({ props }) => /^(Approve|Post now)/.test(words(props.children)) && props.type === "button")
    .map(({ props }) => [words(props.children), props.disabled]), [["Approve", true]]);
  stop();
});
