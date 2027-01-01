import { Suspense, type ReactNode } from "react";
import { cookies } from "next/headers";

import { ConsoleShell } from "@/components/shell/console-shell";
import { WorkspaceLoading } from "@/components/shell/workspace-loading";
import { OwnerTimeZoneSeed } from "@/components/settings/owner-time-zone-seed";
import { ChatSkeleton } from "@/components/shared/skeleton-parts";
import { chatMinimizedCookie } from "@/lib/chat/chat-panel";
import { railOpenCookie } from "@/lib/shared/console-rail";
import { requireUser } from "@/lib/auth/dal";
import { isDesktop } from "@/lib/server/shared/desktop";
import { setupStep } from "@/lib/server/onboarding/setup-step";

// Signed-in navigation validates the session against the current request.
export const instant = false;

type Props = { children: ReactNode; conversation: ReactNode };

async function AuthenticatedConsole({ children, conversation }: Props) {
  const user = await requireUser();
  const jar = await cookies();
  // Apps, External MCP and Incidents open before setup is finished too ((anytime)), without the chat. The first two wait
  // for the agents' keys. The other pages send the person back to their setup ((workspace)/layout.tsx).
  const ready = !(await setupStep(user.id));
  const chatMinimized = jar.get(chatMinimizedCookie)?.value === "1";
  return (
    <ConsoleShell
      email={user.email}
      desktop={isDesktop()}
      chatMinimized={chatMinimized}
      railOpen={jar.get(railOpenCookie)?.value === "1"}
      conversation={ready ? <Suspense fallback={<ChatSkeleton />}>{conversation}</Suspense> : undefined}
    >
      {ready && <OwnerTimeZoneSeed />}
      {children}
    </ConsoleShell>
  );
}

export default function ConsoleLayout({ children, conversation }: Props) {
  return (
    <Suspense fallback={
      <ConsoleShell desktop={isDesktop()} conversation={<ChatSkeleton />}>
        <WorkspaceLoading />
      </ConsoleShell>
    }>
      <AuthenticatedConsole conversation={conversation}>{children}</AuthenticatedConsole>
    </Suspense>
  );
}
