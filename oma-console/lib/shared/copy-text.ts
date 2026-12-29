/** Copies text to the clipboard, including text that is still being fetched when the button is pressed. */

export class CopyError extends Error {
  constructor() { super("Your browser didn’t allow copying. Show it, then select it and copy it yourself."); }
}

/**
 * Pass a function for text to fetch first. Safari only allows a copy that starts inside the click, so the clipboard gets
 * the promise and waits for it. Over plain HTTP a browser has no clipboard, and then nothing is fetched.
 */
export async function copyText(text: string | (() => Promise<string>)): Promise<void> {
  const clipboard = globalThis.navigator?.clipboard;
  if (!clipboard) throw new CopyError();
  if (typeof text === "string") return clipboard.writeText(text).catch(() => { throw new CopyError(); });
  const fetched = text();
  if (typeof ClipboardItem === "function") {
    const blob = fetched.then((value) => new Blob([value], { type: "text/plain" }));
    blob.catch(() => {});
    try { return await clipboard.write([new ClipboardItem({ "text/plain": blob })]); }
    catch { /* The fetch failed, which the next line reports, or this browser takes no promise. */ }
  }
  const value = await fetched;
  return clipboard.writeText(value).catch(() => { throw new CopyError(); });
}
