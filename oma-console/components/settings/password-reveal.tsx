/**
 * Show and Copy for one saved account. The password is fetched on the click, lives in this component's state while it is
 * shown, and is dropped on Hide and on leaving the page.
 */

"use client";

import Link from "next/link";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { ShownPassword } from "@/components/shared/shown-password";
import { useCopy } from "@/components/shared/use-copy";
import { RevealError, revealPassword, type RevealedPassword } from "@/lib/settings/saved-accounts";

export function PasswordReveal({ id, name }: { id: string; name: string }) {
  const [shown, setShown] = useState<RevealedPassword>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Error>();
  const { copied, copy } = useCopy();
  const request = useRef<AbortController>(null);
  const panel = useId();

  const forget = useCallback(() => {
    request.current?.abort();
    setShown(undefined);
    setBusy(false);
    setFailure(undefined);
  }, []);
  // A link keeps this page's state for the way back, and the browser's Back button can bring a whole page back from
  // memory: both are leaving it, so neither may keep the password.
  useEffect(() => {
    const leave = () => flushSync(forget);
    window.addEventListener("pagehide", leave);
    return () => {
      window.removeEventListener("pagehide", leave);
      forget();
    };
  }, [forget]);

  /** Runs one fetch at a time; what comes back after the page was left is dropped. */
  async function run(step: (signal: AbortSignal) => Promise<void>) {
    const { signal } = request.current = new AbortController();
    setBusy(true);
    setFailure(undefined);
    try {
      await step(signal);
    } catch (error) {
      if (!signal.aborted) setFailure(error instanceof Error ? error : new RevealError("Couldn’t get the password. Try again in a moment."));
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }
  const show = () => run(async (signal) => {
    const password = await revealPassword(id, signal);
    if (!signal.aborted) setShown(password);
  });
  const copyIt = () => run(async (signal) => {
    const problem = await copy(async () => (await revealPassword(id, signal)).password);
    if (problem) throw problem;
  });

  return <>
    <div className="pwd-acts">
      <button type="button" className="hst-soft hst-outline" aria-expanded={Boolean(shown)} aria-controls={shown && panel}
        aria-label={`${shown ? "Hide" : "Show"} the password for ${name}`} disabled={busy} onClick={shown ? forget : () => void show()}>
        {shown ? "Hide" : "Show"}</button>
      {!shown && <button type="button" className="hst-soft hst-outline" aria-label={`${copied ? "Copied" : "Copy"} the password for ${name}`}
        disabled={busy} onClick={() => void copyIt()}>{copied ? "Copied" : "Copy"}</button>}
    </div>
    {shown && <dl className="pwd-shown" id={panel}>
      <div><dt>Password</dt><dd><ShownPassword value={shown.password} /></dd></div>
      {shown.previousPassword && <div><dt>Old password</dt><dd><ShownPassword value={shown.previousPassword} label="old password" />
        <small>Still needed if the reset didn’t go through.</small></dd></div>}
    </dl>}
    {failure && <p className="hst-problem pwd-wide" role="alert">{failure.message}
      {failure instanceof RevealError && failure.signIn && <> <Link href="/login?next=/settings/passwords">Sign in again</Link></>}</p>}
  </>;
}
