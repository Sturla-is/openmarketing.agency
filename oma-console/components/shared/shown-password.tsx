/** A password the owner asked to see, with its Copy button. Approvals and Settings → Passwords both show one this way. */

"use client";

import { useCopy } from "./use-copy";

export function ShownPassword({ value, label = "password" }: { value: string; label?: string }) {
  const { copied, error, copy } = useCopy();
  // A browser's page translation would send the password to its server.
  return <>
    <code translate="no">{value}</code>{" "}
    <button className="ds-quiet" type="button" aria-label={`${copied ? "Copied" : "Copy"} ${label}`} onClick={() => void copy(value)}>
      {copied ? "Copied" : "Copy"}
    </button>
    {error && <span role="alert" className="ds-problem"> {error.message}</span>}
  </>;
}
