"use client";

import { Check, Copy } from "lucide-react";
import { useRef } from "react";

import { useCopy } from "@/components/shared/use-copy";

/** Code a person pastes exactly, such as a directory's badge for their site: where it goes, and Copy at the top right. */
export function CodeBlock({ label, code }: { label: string; code: string }) {
  const { copied, error, copy } = useCopy();
  const text = useRef<HTMLElement>(null);
  async function press() {
    // Over plain HTTP a browser has no clipboard. The code is then selected, so the person's own copy takes it.
    if (await copy(code) && text.current) window.getSelection()?.selectAllChildren(text.current);
  }
  return <figure className="code-block">
    <figcaption>
      <span>{label}</span>
      <button type="button" aria-label={copied ? "Copied" : error ? "Selected. Copy it yourself." : `Copy the code for ${label}`} onClick={() => void press()}>
        {copied ? <Check size={14} strokeWidth={2.6} aria-hidden="true" /> : <Copy size={14} strokeWidth={2.2} aria-hidden="true" />}
        {copied ? "Copied" : error ? "Selected" : "Copy"}
      </button>
    </figcaption>
    <pre><code ref={text}>{code}</code></pre>
  </figure>;
}

/** The code a listing's owner adds to their own site before OMA submits it, each in its own block. */
export function SiteCode({ code }: { code: readonly { label: string; code: string }[] }) {
  if (!code.length) return null;
  return <section className="site-code" aria-label="Code for your site">
    <p>Add this to your site. OMA checks it is there before it submits the listing.</p>
    {code.map((item, index) => <CodeBlock key={index} label={item.label} code={item.code} />)}
  </section>;
}
