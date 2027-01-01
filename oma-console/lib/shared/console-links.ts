/**
 * The Console's shareable paths. Every screen an agent may send someone to has one, and oma-agent builds the
 * same paths (hermes_cli/oma_workspace/links.py), so change both together.
 */

// Path segments are percent-encoded and queries form-encoded, exactly as Python's quote() and urlencode() do.
const part = encodeURIComponent;

/** Where "Report a problem" goes, under "Need help?": a new issue on OMA's GitHub repository. */
export const helpIssueUrl = "https://github.com/useoma/openmarketing.agency/issues/new";
/** OMA's documentation, built from `oma-docs`. */
export const docsUrl = "https://docs.openmarketing.agency";

/** One approval, open for review. */
export const approvalPath = (campaignId: string, publicationId: string) => `/approvals/${part(campaignId)}/${part(publicationId)}`;
/** A campaign's approvals queue, or every campaign's. */
export const approvalsPath = (campaignId?: string) => campaignId ? "/approvals?" + new URLSearchParams({ campaign: campaignId }) : "/approvals";
/** What went out and what people decided: in one campaign, or in all of them. */
export const historyPath = (campaignId?: string) => campaignId ? "/history?" + new URLSearchParams({ campaign: campaignId }) : "/history";
/** One Kanban card, open in the task board. */
/** One approval, open on the board's own page. With a chat beside it, the page then stays as it is while the chat works. */
export const boardApprovalPath = (campaignId: string, publicationId: string) =>
  "/approvals?" + new URLSearchParams({ publication: `${campaignId}/${publicationId}` });
/** One blocked Kanban card, open in Approvals where a person answers it. */
export const blockedTaskPath = (board: string, taskId: string) => "/approvals?" + new URLSearchParams({ task: `${board}/${taskId}` });
/** An asset's page with a new chat beside it, started with that asset to edit. */
export const assetEditHref = (campaign: string, name: string, version: number) =>
  `${previewPath(campaign, name, version)}&${new URLSearchParams({ chat: "new", asset: `${campaign}/${name}/${version}` })}`;
/** One run of a Kanban card: what the agent thought and did. */
/** A campaign, on one of its tabs. */
export const campaignPath = (campaignId: string, view?: string) => `/campaigns/${part(campaignId)}` + (view ? "?" + new URLSearchParams({ view }) : "");
/** The campaign's Assets tab: on one type, or with a note the agents keep open, such as the scout's trends. */
export const campaignAssetsPath = (campaignId: string, open: { type?: string; note?: string } = {}) =>
  `/campaigns/${part(campaignId)}?` + new URLSearchParams({ view: "assets", ...(open.type && { type: open.type }), ...(open.note && { note: open.note }) });
/** The setup chat: picking a campaign of the plan, or going on with the one given. */
export const campaignSetupPath = (campaignId?: string) => "/onboarding/plan" + (campaignId ? "?" + new URLSearchParams({ campaign: campaignId }) : "");
/** A campaign's Tools, offering the tools a card waits for that the campaign doesn't have yet (`connect`). */
export const campaignToolsPath = (campaignId: string, tools: string[] = []) =>
  `/campaigns/${part(campaignId)}?` + new URLSearchParams(tools.length ? { view: "tools", connect: tools.join(",") } : { view: "tools" });
/** A campaign's task list, opened on one group (such as done) when given. */
export const campaignTasksPath = (campaignId: string, status?: string) =>
  `/campaigns/${part(campaignId)}?` + new URLSearchParams(status ? { view: "tasks", status } : { view: "tasks" });
/** A draft's own editor page; `from` says where its back button returns to. */
export const draftEditorPath = (campaignId: string, publicationId: string, from?: "approvals") =>
  `/campaigns/${part(campaignId)}/drafts/${part(publicationId)}` + (from ? "?" + new URLSearchParams({ from }) : "");
/** Whether a path is a draft's editor, which takes the screen beside its chat: no sidebar, and the chat always open. */
export const isDraftEditorPath = (pathname: string) => /^\/campaigns\/[^/]+\/drafts\/[^/]+\/?$/.test(pathname);
/** One chat conversation. oma-agent builds the same path; `/chat` redirects to Home, the chat's own page. */
export const chatPath = (chatId: string) => "/chat?" + new URLSearchParams({ chat: chatId });
/** A published preview, such as a newsletter template, at its newest version or the one given. */
export const previewPath = (campaignId: string, name: string, version?: number) =>
  `/previews/${part(campaignId)}/${part(name)}` + (version ? "?" + new URLSearchParams({ version: String(version) }) : "");
