/**
 * The top of every page under Connections, Server and Settings: the section's icon and title, one line on what it holds,
 * and its tabs. A page can put its main action (Add a service) beside the title. The desktop app has no server to look
 * after, so it leaves out what needs one.
 */

"use client";

import Link from "next/link";
import type { ReactNode } from "react";

import { SectionIcon } from "@/components/settings/section-icon";
import { useDesktopMode } from "@/components/shell/desktop-mode";
import { sectionOfTab, sections, shownTabs, type SettingsTab } from "@/lib/settings/settings-sections";

export type { SettingsTab };

export function SettingsNavigation({ current, action }: { current: SettingsTab; action?: ReactNode }) {
  const desktop = useDesktopMode();
  const id = sectionOfTab(current);
  const section: { title: string; about: string; desktop?: string } = sections[id];
  return (
    <>
      <header className="stg-head">
        <div>
          <h1 tabIndex={-1}><SectionIcon id={id} />{section.title}</h1>
          {action}
        </div>
        <p>{desktop && section.desktop || section.about}</p>
      </header>
      <nav className="stg-tabs" aria-label={section.title}>
        {shownTabs(id, desktop).map(({ id: tab, href, label }) => (
          <Link key={tab} href={href} className="stg-tab" aria-current={current === tab ? "page" : undefined}>{label}</Link>
        ))}
      </nav>
    </>
  );
}

/** A page of a section: the shared top, then the tab's own content. */
export function SettingsPage({ current, action, className, children }: {
  current: SettingsTab;
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={className ? `stg-page ${className}` : "stg-page"}>
      <SettingsNavigation current={current} action={action} />
      {children}
    </div>
  );
}
