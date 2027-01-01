/**
 * A link to other days of the calendar. The chat open beside them stays open, such as the one "Add Event" started. While
 * the days are being read it marks itself, so the Week and Month switch moves and the board dims at once (calendar.css).
 */

"use client";

import Link, { useLinkStatus } from "next/link";
import { useSearchParams } from "next/navigation";
import type { ComponentProps } from "react";

function Going() {
  return useLinkStatus().pending ? <i data-going="" hidden /> : null;
}

export function CalendarLink({ href, children, ...link }: { href: string } & Omit<ComponentProps<typeof Link>, "href">) {
  const chat = useSearchParams()?.get("chat");
  return <Link href={chat ? `${href}&${new URLSearchParams({ chat })}` : href} {...link}>{children}<Going /></Link>;
}
