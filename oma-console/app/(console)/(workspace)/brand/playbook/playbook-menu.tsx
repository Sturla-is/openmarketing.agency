"use client";

/**
 * The Playbook's menu: it stays beside the text, jumps to each part, and marks the one being read. On a phone it folds
 * into one line that names that part and opens over the text. An older address of one part, `?section=`, opens there.
 */

import { ChevronDown, List } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { useCurrentSection } from "@/components/documents/use-current-section";

export function PlaybookMenu({ parts, asked }: { parts: { id: string; title: string }[]; asked?: string }) {
  const [open, setOpen] = useState(false);
  const [reading, pick] = useCurrentSection(parts.map(({ id }) => id), asked);
  const current = parts.find(({ id }) => id === reading) ?? parts[0];
  const menu = useRef<HTMLElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();

  useEffect(() => { if (asked) document.getElementById(asked)?.scrollIntoView(); }, [asked]);

  // A playbook with more parts than the window is tall: the part being read stays in view in the menu too.
  useEffect(() => {
    const item = list.current?.querySelector<HTMLElement>("[aria-current]");
    if (item) list.current?.scrollTo({ top: item.offsetTop - list.current.clientHeight / 2 });
  }, [current?.id, open]);

  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => { if (!menu.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (menu.current?.contains(document.activeElement)) toggle.current?.focus();
      setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  return (
    <nav className="bp-menu bp-parts-menu" aria-label="Parts of the playbook" ref={menu}>
      <button type="button" className="bp-parts-toggle" ref={toggle} aria-expanded={open} aria-controls={listId} onClick={() => setOpen(!open)}>
        <List size={16} aria-hidden="true" />
        <span><span className="sr-only">Go to another part. You are at: </span>{current?.title}</span>
        <ChevronDown size={15} aria-hidden="true" />
      </button>
      <div className="bp-menu-g" id={listId} ref={list} data-open={open || undefined}>
        {parts.map(({ id, title }) => (
          <a key={id} href={"#" + id} aria-current={id === current?.id ? "location" : undefined}
            onClick={(event) => {
              if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
              pick(id);
              setOpen(false);
            }}>{title}</a>
        ))}
      </div>
    </nav>
  );
}
