import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";

import { AuthLayout } from "@/components/shell/auth-layout";
import { getDb } from "@/lib/db";
import { isDesktop } from "@/lib/server/shared/desktop";
import { loadSettings } from "@/lib/server/shared/settings";
import { RegisterForm } from "./register-form";

export const metadata: Metadata = { title: "Create account" };

async function Registration() {
  await connection();
  if (getDb().prepare("SELECT 1 FROM users WHERE slot = 1").get()) {
    return <p className="auth-note" role="status">Registration is closed. Sign in with your existing account.</p>;
  }
  if (!loadSettings().registrationEnabled) {
    if (isDesktop()) return <p className="auth-note" role="status">OMA isn’t ready yet. Close the app and open it again.</p>;
    return (
      <p className="auth-note" role="status">
        <span>
          Web registration is closed on this installation. Create the owner account on the host
          with <code>oma register --email you@example.com</code>, then sign in.
        </span>
      </p>
    );
  }
  return <RegisterForm />;
}

export default function Page() {
  return (
    <AuthLayout register>
      <Suspense fallback={<p className="auth-note" role="status">Checking registration…</p>}>
        <Registration />
      </Suspense>
    </AuthLayout>
  );
}
