/** The rows at the sidebar's foot that open a small menu above them: Need help?, and the account with Sign out. */

"use client";

import { useEffect, useRef, useState, type KeyboardEvent as KeyPress, type ReactNode } from "react";
import { BookOpen, Flag, LogOut, MessageCircle } from "lucide-react";

import { logoutAction } from "@/app/actions/auth";
import { OmaIcon } from "@/components/shared/oma-icons";
import { greetingName } from "@/lib/onboarding/greeting-name";
import { docsUrl, helpIssueUrl } from "@/lib/shared/console-links";
import { cn } from "@/lib/shared/utils";

/** A row and its menu. A press opens it; Escape, a press anywhere else or a move to another row closes it. */
function RailMenu({ className, icon, label, title = label, children }: {
  className?: string; icon: ReactNode; label: string; title?: string;
  /** What the menu holds; a choice that stays on the page closes it with `close`. */
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => { if (!box.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // The choice the person was on goes with the menu, so they are back on its row.
      if (box.current?.contains(document.activeElement)) row.current?.focus();
      setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", escape); };
  }, [open]);
  /** The arrow keys go from choice to choice, as in any menu. */
  function move(event: KeyPress<HTMLDivElement>) {
    if (!open || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
    event.preventDefault();
    const choices = [...event.currentTarget.querySelectorAll<HTMLElement>("[role=menuitem]")];
    const at = choices.indexOf(document.activeElement as HTMLElement);
    choices.at(event.key === "ArrowDown" ? (at + 1) % choices.length : Math.max(at, 0) - 1)?.focus();
  }
  return (
    <div className={cn("rail-more", className)} ref={box} onKeyDown={move}
      onBlur={({ currentTarget, relatedTarget }) => { if (relatedTarget && !currentTarget.contains(relatedTarget)) setOpen(false); }}>
      <button type="button" className="rail-item" ref={row} aria-expanded={open} aria-haspopup="menu" title={title} onClick={() => setOpen(!open)}>
        <span className="rail-icon">{icon}</span>
        <span className="rail-label">{label}</span>
      </button>
      {open && <div className="rail-menu" role="menu" aria-label={label} tabIndex={-1}>{children(() => setOpen(false))}</div>}
    </div>
  );
}

/** A round initial and the person's name; its menu has their email and Sign out. */
export function RailAccount({ email }: { email: string }) {
  const name = greetingName(email) ?? email;
  return (
    <RailMenu icon={<span className="rail-avatar" aria-hidden="true">{email[0].toUpperCase()}</span>} label={name} title={email}>{() => <>
      <p><b>{name}</b><span>{email}</span></p>
      <form action={logoutAction}>
        <button type="submit" role="menuitem"><LogOut size={16} aria-hidden="true" />Sign out</button>
      </form>
    </>}</RailMenu>
  );
}

/**
 * Need help?: ask OMA in the chat, which is there once setup is done, read the docs, or report a problem as an issue on
 * OMA's GitHub repository.
 */
export function RailHelp({ onAsk }: { onAsk?: () => void }) {
  return (
    <RailMenu className="rail-help" icon={<OmaIcon name="railHelp" />} label="Need help?">{(close) => <>
      {onAsk && <button type="button" role="menuitem" onClick={() => { close(); onAsk(); }}><MessageCircle size={16} aria-hidden="true" />Ask OMA</button>}
      <a role="menuitem" href={docsUrl} target="_blank" rel="noreferrer" onClick={close}><BookOpen size={16} aria-hidden="true" />Read the docs</a>
      <a role="menuitem" href={helpIssueUrl} target="_blank" rel="noreferrer" onClick={close}><Flag size={16} aria-hidden="true" />Report a problem</a>
    </>}</RailMenu>
  );
}
