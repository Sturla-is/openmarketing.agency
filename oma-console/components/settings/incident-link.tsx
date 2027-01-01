"use client";

/** A link within Incidents: it keeps the chat open beside the page. */

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import type { ComponentProps } from "react";

/** `href` with the address's chat, and the asset a new chat edits. */
export function keepChat(href: string, search: Pick<URLSearchParams, "get"> | null) {
  const url = new URL(href, "http://console");
  for (const name of ["chat", "asset"]) {
    const value = search?.get(name);
    if (value) url.searchParams.set(name, value);
  }
  return url.pathname + url.search + url.hash;
}

/** Reads the address in the browser: a chat's first message adds its thread there without loading the page again. */
export function IncidentLink({ href, ...props }: Omit<ComponentProps<typeof Link>, "href"> & { href: string }) {
  return <Link {...props} href={keepChat(href, useSearchParams())} />;
}
