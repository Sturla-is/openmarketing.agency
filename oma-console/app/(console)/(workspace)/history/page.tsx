/** History: who did what in the campaigns, newest first. Approvals is what waits now, Calendar what comes next. */

import { Suspense } from "react";
import { HistorySkeleton } from "@/components/shell/page-skeletons";

import { requireUser } from "@/lib/auth/dal";
import type { HistoryPage } from "@/lib/publications/history";
import { WorkspaceRequestError } from "@/lib/server/agent/agent-workspace";
import { readHistory } from "@/lib/server/publications/history";
import { loadPageWorkspace } from "@/lib/server/agent/page-workspace";

import { HistoryView } from "./history-view";
import "./history.css";

export const metadata = { title: "History" };
type Props = { searchParams: Promise<{ campaign?: string | string[] }> };

async function History({ searchParams }: Props) {
  const user = await requireUser();
  const { campaign: campaignValue } = await searchParams;
  const { records } = await loadPageWorkspace();
  const campaigns = (records?.campaigns ?? []).map(({ id, name, tone }) => ({ id, name, tone }));
  const campaign = typeof campaignValue === "string" && campaigns.some(({ id }) => id === campaignValue) ? campaignValue : undefined;
  let page: HistoryPage = { items: [], nextBefore: null, unavailable: [], skipped: 0 };
  let error: string | undefined;
  try {
    page = await readHistory(campaign ? { campaign } : {});
  } catch (cause) {
    if (!(cause instanceof WorkspaceRequestError)) throw cause;
    error = cause.message;
  }
  // Not keyed by campaign: who did it and what it was stay chosen when the reader picks another campaign.
  return <HistoryView viewer={{ id: user.id, email: user.email }} campaigns={campaigns} campaign={campaign}
    first={page} error={error} />;
}

export default function HistoryPageRoute(props: Props) {
  return <Suspense fallback={<HistorySkeleton />}><History {...props} /></Suspense>;
}
