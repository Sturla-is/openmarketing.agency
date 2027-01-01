/**
 * The Approve button with its second choice: a small arrow beside it opens a menu whose one line approves the draft and
 * sends it out right away. It sits behind the arrow because it can't be taken back, and the card asks once more before
 * it does it.
 */

"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode, type ToggleEvent } from "react";
import { ChevronDown } from "lucide-react";

const gap = 6, edge = 8;

export function SplitApprove({ children, choice, disabled, onChoose }: {
  /** The Approve button itself. */
  children: ReactNode;
  /** The second choice, in words: "Approve and post now". */
  choice: string;
  disabled: boolean;
  onChoose: () => void;
}) {
  const id = useId();
  const arrow = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const list = menu.current;
    if (!open || !list) return;
    list.querySelector("button")?.focus();
    // The menu stands still on the screen, so it goes when the page under it moves.
    const moved = () => list.hidePopover();
    document.addEventListener("scroll", moved, true);
    window.addEventListener("resize", moved);
    return () => {
      document.removeEventListener("scroll", moved, true);
      window.removeEventListener("resize", moved);
    };
  }, [open]);

  function close() {
    menu.current?.hidePopover();
    arrow.current?.focus({ preventScroll: true });
  }

  /** Over the button, where the open card has its room, or under it when the screen has more there. */
  function place({ newState, currentTarget }: ToggleEvent<HTMLDivElement>) {
    if (newState !== "open" || !arrow.current) return;
    const { clientWidth, clientHeight } = document.documentElement;
    const { right, top, bottom } = arrow.current.getBoundingClientRect();
    const up = top > clientHeight - bottom;
    Object.assign(currentTarget.style, { right: `${Math.max(edge, clientWidth - right)}px`, left: "auto",
      top: up ? "auto" : `${bottom + gap}px`, bottom: up ? `${clientHeight - top + gap}px` : "auto" });
  }

  function keys(event: KeyboardEvent) {
    if (!open) {
      // A menu button opens with the arrow keys too.
      if (event.target === arrow.current && !disabled && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
        event.preventDefault();
        menu.current?.showPopover();
      }
      return;
    }
    // The open card under the menu closes on Escape and steps on J and K, so a key pressed in the menu stays in it.
    event.stopPropagation();
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    } else if (event.key === "Tab") menu.current?.hidePopover();
  }

  return <div className="ap-split" onKeyDown={keys}>
    {children}
    <button ref={arrow} type="button" className="cb pri q-cush ap-split-more" popoverTarget={id} disabled={disabled}
      aria-label="More ways to approve" title="More ways to approve" aria-haspopup="menu" aria-expanded={open}>
      <ChevronDown size={16} strokeWidth={2.4} aria-hidden="true" /></button>
    {/* In the browser's top layer, so the card's own scrolling never cuts it off. */}
    <div ref={menu} id={id} popover="auto" className="ap-menu" role="menu" aria-label="More ways to approve" onBeforeToggle={place}
      onToggle={({ newState }) => setOpen(newState === "open")}>
      <button type="button" role="menuitem" tabIndex={-1} onClick={() => { close(); onChoose(); }}>{choice}</button>
    </div>
  </div>;
}
