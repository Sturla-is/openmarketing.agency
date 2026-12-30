/** Settings → Passwords: every account OMA keeps, and its password when the owner asks for it. */

import type { Metadata } from "next";
import { Suspense } from "react";

import { PasswordSettings } from "@/components/settings/password-settings";
import { SettingsPage } from "@/components/settings/settings-navigation";
import { SettingsBodySkeleton } from "@/components/shell/page-skeletons";
import { requireUser } from "@/lib/auth/dal";
import { loadPageWorkspace } from "@/lib/server/agent/page-workspace";
import { productAccountHref, readSavedAccounts } from "@/lib/server/settings/saved-accounts";
import { isDesktop } from "@/lib/server/shared/desktop";

import "@/components/settings/settings-shell.css";
import "../settings.css";
import "./passwords.css";

export const metadata: Metadata = { title: "Passwords" };

async function Passwords() {
  await requireUser();
  const saved = await readSavedAccounts();
  if (saved.accounts.some(({ kind }) => kind === "product")) {
    const campaigns = (await loadPageWorkspace()).records?.campaigns ?? [];
    saved.accounts = saved.accounts.map((account) => account.kind === "product"
      ? { ...account, changeHref: productAccountHref(account, campaigns) } : account);
  }
  return <PasswordSettings saved={saved} desktop={isDesktop()} />;
}

export default function PasswordsPage() {
  return (
    <SettingsPage current="passwords">
      <Suspense fallback={<SettingsBodySkeleton label="Loading passwords…" />}>
        <Passwords />
      </Suspense>
    </SettingsPage>
  );
}
