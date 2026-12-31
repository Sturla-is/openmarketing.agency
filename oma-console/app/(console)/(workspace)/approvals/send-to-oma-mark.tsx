/** "Send to OMA" under a picture of the bar it goes up to. A phone has no such bar: there it is copied into a bookmark. */

"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowUp, Bookmark, Check, Copy, Download } from "lucide-react";

import { bookmarkFile, bookmarkName, sendToOma } from "@/lib/publications/send-to-oma";

/** Saves the bookmark as a file with OMA's logo in it, for the browser to import. */
async function saveWithLogo() {
  const response = await fetch("/icon.png");
  if (!response.ok) throw new Error(`OMA's logo didn't load: ${response.status}`);
  const picture = await response.blob();
  const logo = await new Promise<string>((done, failed) => {
    const reader = new FileReader();
    reader.onload = () => done(String(reader.result));
    reader.onerror = () => failed(reader.error);
    reader.readAsDataURL(picture);
  });
  const file = URL.createObjectURL(new Blob([bookmarkFile(window.location.origin, logo)], { type: "text/html" }));
  Object.assign(document.createElement("a"), { href: file, download: "send-to-oma.html" }).click();
  window.setTimeout(() => URL.revokeObjectURL(file), 4000);
}

export function SendToOmaMark({ phone }: { phone: boolean }) {
  const mark = useRef<HTMLAnchorElement>(null);
  const [pressed, setPressed] = useState(false);
  const [copied, setCopied] = useState(false);
  const [saved, setSaved] = useState<boolean>();
  // React refuses a script as an address. This one is only dragged into the bookmarks or copied, never followed here.
  useEffect(() => mark.current?.setAttribute("href", sendToOma(window.location.origin)), []);

  async function copy() {
    await navigator.clipboard.writeText(sendToOma(window.location.origin)).then(() => setCopied(true), () => setCopied(false));
  }

  const byHand = <ol>
    <li>Open this card in your phone’s own browser, such as Safari or Chrome, not inside a chat app.</li>
    <li>Copy the bookmark. <button type="button" className="cb wh sm q-cush" onClick={copy}>
      {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}{copied ? "Copied" : "Copy"}</button></li>
    <li>Save any page as a bookmark and name it “{bookmarkName}”.</li>
    <li>Edit that bookmark: paste what you copied in place of its address.</li>
  </ol>;
  if (phone) return <div className="tick-add tick-more">{byHand}</div>;

  return <div className="tick-add">
    <div className="tick-browser" aria-hidden="true">
      <span className="tick-address"><i /><i /><i /><u /></span>
      <span className="tick-bar"><s /><b><Bookmark size={12} strokeWidth={2.4} />{bookmarkName}</b><s /></span>
    </div>
    <ArrowUp className="tick-up" size={20} strokeWidth={2.4} aria-hidden="true" />
    <a ref={mark} className="tick-mark" draggable onClick={(event) => { event.preventDefault(); setPressed(true); }}>
      <Bookmark size={16} strokeWidth={2.4} aria-hidden="true" />{bookmarkName}</a>
    <p className="tick-note" role="status">{pressed ? "Hold it and drag it up to the bar. You press it later, on the site’s page."
      : <>No bar under the address? Press <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>B</kbd>, or <kbd>⌘</kbd> <kbd>Shift</kbd> <kbd>B</kbd> on a Mac.</>}</p>
    <details className="tick-more"><summary>Put OMA’s logo on it</summary>
      <p>A bookmark you drag gets a plain globe. Once it’s on your bar, Chrome 162 and newer can take the logo from a file:</p>
      <ol>
        <li>Save the file. <button type="button" className="cb wh sm q-cush" onClick={() => saveWithLogo().then(() => setSaved(true), () => setSaved(false))}>
          {saved ? <Check size={14} aria-hidden="true" /> : <Download size={14} aria-hidden="true" />}{saved ? "Saved" : "Save"}</button>
          {saved === false && <span role="alert"> That didn’t work. Press it again.</span>}</li>
        <li>Open a new tab, type <kbd>chrome://bookmarks</kbd> in the address bar and press Enter.</li>
        <li>Press ⋮ at the top right of that page, then “Import bookmarks”, and pick the file. The logo shows up on your bar.</li>
        <li>You can now delete the folder “Imported”.</li>
      </ol>
    </details>
    <details className="tick-more"><summary>On a phone</summary>{byHand}</details>
  </div>;
}
