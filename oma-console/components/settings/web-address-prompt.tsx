/**
 * After onboarding, Home asks once for a lasting web address when OMA has none: readers must open the newsletter's
 * links, sign-up pages and the blog. The prompt only explains why; Settings → Hosting has the steps.
 */

"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { Cushion } from "@/components/design-system";
import { HarborDialog } from "@/components/design-system/dialog";
import { TUNNEL_SETUP_PATH, WEB_ADDRESS_PROMPT_CLOSED, asksForWebAddress } from "@/lib/apps/web-address";

export function WebAddressPrompt() {
  const [open, setOpen] = useState(false);

  // Nothing shows when hosting can't be read.
  useEffect(() => {
    if (window.localStorage.getItem(WEB_ADDRESS_PROMPT_CLOSED)) return;
    const controller = new AbortController();
    fetch("/api/settings/hosting", { signal: controller.signal, cache: "no-store" })
      .then((response) => response.ok ? response.json() : null)
      .then((status: { mode?: unknown; editable?: unknown } | null) => { if (status && asksForWebAddress(status)) setOpen(true); })
      .catch(() => {});
    return () => controller.abort();
  }, []);

  function close() {
    window.localStorage.setItem(WEB_ADDRESS_PROMPT_CLOSED, "1");
    setOpen(false);
  }

  if (!open) return null;
  return <HarborDialog title="Give OMA a lasting web address" onClose={close}
    description="People open the links in your emails, your sign-up pages and your blog. These need an HTTPS address on your own domain.">
    <p className="ds-note">Until then, a newsletter list gets a temporary address that changes when the server restarts.
      You can do this later in Settings → Hosting.</p>
    <div className="ds-dialog-foot">
      <button type="button" className="ds-quiet" onClick={close}>Not now</button>
      <Cushion asChild tone="navy" size="control"><Link href={TUNNEL_SETUP_PATH} onClick={close}>Set up the address</Link></Cushion>
    </div>
  </HarborDialog>;
}
