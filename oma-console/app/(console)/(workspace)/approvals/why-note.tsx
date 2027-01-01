/**
 * Why OMA wrote a draft the way it did, on its open view: a title, then the first two lines of the agent's reason and
 * "Show more" for the rest. A reason that fits in two lines has no button.
 */

"use client";

import { useEffect, useId, useRef, useState } from "react";

export function WhyNote({ children }: { children: string }) {
  const id = useId();
  const words = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  // How many lines it takes depends on the width it gets, so it is measured again whenever that changes. Unfolded, it
  // hides nothing, and what it hid before still says that it can fold again.
  useEffect(() => {
    const box = words.current;
    if (!box || open) return;
    const measure = () => setCut(box.scrollHeight > box.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, [open, children]);
  return <section className="ap-why" aria-labelledby={`${id}-title`}>
    <h3 id={`${id}-title`}>Why OMA wrote it this way</h3>
    <p ref={words} id={`${id}-words`} data-open={open || undefined}>{children}</p>
    {cut && <button type="button" className="qb" aria-expanded={open} aria-controls={`${id}-words`} onClick={() => setOpen(!open)}>
      {open ? "Show less" : "Show more"}</button>}
  </section>;
}
