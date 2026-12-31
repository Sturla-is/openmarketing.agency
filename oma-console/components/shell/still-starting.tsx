/** The desktop app's line while something isn't ready, such as OMA that doesn't answer yet, with the one button that looks again. */

"use client";

import { useRouter } from "next/navigation";
import { useTransition, type ReactNode } from "react";

import { Cushion } from "@/components/design-system";
import { stillStarting } from "@/lib/desktop/plain-words";

export function StillStarting({ retry, line = stillStarting }: {
  /** How a page that reads by itself looks again. */
  retry?: () => void;
  /** What isn't ready, when it isn't OMA itself. */
  line?: string;
}) {
  const router = useRouter();
  const [trying, startTry] = useTransition();
  return (
    <div className="ds-warn still-starting" data-oma={line === stillStarting || undefined}>
      <span role="alert">{line}</span>
      <Cushion type="button" size="xs" tone="white" disabled={trying} onClick={retry ?? (() => startTry(() => router.refresh()))}>
        {trying ? "Trying…" : "Try again"}</Cushion>
    </div>
  );
}

/** A page's problem as the page writes it, or that line. Only the desktop app's server answers with it. */
export function Problem({ error, retry, children }: { error?: string; retry?: () => void; children: ReactNode }) {
  return error === stillStarting ? <StillStarting retry={retry} /> : children;
}
