/** Copying a password shown in Approvals: it waits for its text and says when the clipboard can't take it. */

import assert from "node:assert/strict";
import { test } from "node:test";

import { copyText, CopyError } from "../lib/shared/copy-text";

test("a copy waits for its text, reports a failed fetch as such, and fetches nothing without a clipboard", async (t) => {
  const real = Object.getOwnPropertyDescriptor(globalThis, "navigator")!;
  const clipboard = (value: unknown) => Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: value } });
  t.after(() => Object.defineProperty(globalThis, "navigator", real));
  const written: string[] = [];
  clipboard({ writeText: async (value: string) => { written.push(value); } });
  await copyText(async () => "one");
  await copyText("two");
  assert.deepEqual(written, ["one", "two"]);
  await assert.rejects(copyText(async () => { throw new Error("Gone."); }), /Gone\./);
  clipboard({ writeText: async () => { throw new Error("denied"); } });
  await assert.rejects(copyText("three"), CopyError);
  clipboard(undefined);
  await assert.rejects(copyText(async () => assert.fail("must not fetch")), CopyError);
});
