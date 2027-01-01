/**
 * A row's quiet ⋮ button and the short list of what can be done to it, as the design draws tool rows. The arrow keys go
 * from choice to choice; a choice or Escape closes the list and puts the keyboard back on the button.
 */

"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent as KeyPress } from "react";
import { EllipsisVertical } from "lucide-react";

export type MoreItem = { label: string; onSelect: () => void; disabled?: boolean; danger?: boolean };

export function MoreMenu({ label, items, disabled }: { label: string; items: MoreItem[]; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const box = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => { if (!box.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (box.current?.contains(document.activeElement)) button.current?.focus();
      setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  function move(event: KeyPress<HTMLSpanElement>) {
    if (!open || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
    event.preventDefault();
    const choices = [...event.currentTarget.querySelectorAll<HTMLElement>("[role=menuitem]:not(:disabled)")];
    const at = choices.indexOf(document.activeElement as HTMLElement);
    choices.at(event.key === "ArrowDown" ? (at + 1) % choices.length : Math.max(at, 0) - 1)?.focus();
  }
  return (
    <span className="more-menu" ref={box} onKeyDown={move}
      onBlur={({ currentTarget, relatedTarget }) => { if (relatedTarget && !currentTarget.contains(relatedTarget)) setOpen(false); }}>
      <button type="button" className="more-menu-button" ref={button} aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open}
        aria-controls={id} disabled={disabled} onClick={() => setOpen(!open)}>
        <EllipsisVertical size={18} strokeWidth={2} aria-hidden="true" />
      </button>
      {open && (
        <span className="more-menu-list" id={id} role="menu">
          {items.map((item) => (
            <button key={item.label} type="button" role="menuitem" disabled={item.disabled} data-danger={item.danger || undefined}
              onClick={() => { button.current?.focus(); setOpen(false); item.onSelect(); }}>{item.label}</button>
          ))}
        </span>
      )}
    </span>
  );
}
