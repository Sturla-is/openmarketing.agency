/** The page while the console itself loads: a setup tab already in its own shape, any other page in a general one. */

"use client";

import { usePathname } from "next/navigation";

import { SettingsSkeleton } from "@/components/shell/page-skeletons";
import { Loading } from "@/components/ui/loading";
import { tabOf } from "@/lib/settings/settings-sections";

import "@/components/settings/settings-shell.css";

export function WorkspaceLoading() {
  const tab = tabOf(usePathname());
  return tab ? <SettingsSkeleton current={tab} /> : <Loading label="Loading workspace…" />;
}
