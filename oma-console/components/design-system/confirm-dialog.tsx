/**
 * Draws the question `confirmAction` asks, over whatever is open, another dialog included. As with the browser's own
 * dialog, no key or press in it reaches the page under it: a popover stays open, and a list doesn't step on. It starts on
 * the button that changes nothing, and focus goes back to where it was.
 */

"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { currentQuestion, watchQuestion, type AskedQuestion } from "./confirm-action";
import { Cushion } from "./cushion";

const nothingAsked = () => undefined;
const keep = (event: { stopPropagation: () => void }) => event.stopPropagation();

export function ConfirmDialog() {
  const question = useSyncExternalStore(watchQuestion, currentQuestion, nothingAsked);
  return question ? <OpenQuestion question={question} /> : null;
}

function OpenQuestion({ question: { title, about, yes, no = "Cancel", danger, answer } }: { question: AskedQuestion }) {
  const safe = useRef<HTMLButtonElement>(null);
  const [from] = useState(() => document.activeElement);
  const page = usePathname();
  const [askedOn] = useState(page);
  // A question belongs to the page it was asked on. Leaving that page is a no, whether by a link that was still loading
  // or by the browser's Back button, which can also change just what the page shows.
  useEffect(() => { if (page !== askedOn) answer(false); }, [page, askedOn, answer]);
  useEffect(() => {
    const leave = () => answer(false);
    window.addEventListener("popstate", leave);
    return () => window.removeEventListener("popstate", leave);
  }, [answer]);
  // One that takes another's place starts on the button that changes nothing too.
  useEffect(() => { safe.current?.focus(); }, [answer]);

  return <Dialog.Root open onOpenChange={(open) => { if (!open) answer(false); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="ds-scrim" data-question="" onPointerDown={keep} onClick={() => answer(false)} />
      <Dialog.Content className="ds-dialog" data-question="" role="alertdialog" {...(about ? {} : { "aria-describedby": undefined })}
        onPointerDown={keep} onKeyDown={keep} onEscapeKeyDown={keep}
        onOpenAutoFocus={(event) => { event.preventDefault(); safe.current?.focus(); }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          // Unless what it was asked for has already moved focus on.
          if (document.activeElement === document.body && from instanceof HTMLElement) from.focus({ preventScroll: true });
        }}>
        <div className="ds-dialog-head"><Dialog.Title asChild><h2>{title}</h2></Dialog.Title></div>
        {about && <Dialog.Description className="ds-dialog-sub">{about}</Dialog.Description>}
        <div className="ds-dialog-foot">
          <Cushion ref={safe} type="button" size="control" onClick={() => answer(false)}>{no}</Cushion>
          <Cushion type="button" size="control" tone={danger ? "coral" : "navy"} onClick={() => answer(true)}>{yes}</Cushion>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
