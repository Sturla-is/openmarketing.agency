/** Authenticates project setup submissions and opens the workspace after agent delivery or a skip. */

"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requireUser } from "@/lib/auth/dal";
import { AgentChatError, answerAgentPrompt } from "@/lib/server/agent/agent-chat";
import { reopenAgentSetup, requireAgentSetup } from "@/lib/server/agent/agent-setup";
import { keysRefused } from "@/lib/server/agent/agent-workspace";
import {
  describesProject, filesOnlySetup, readProjectFiles, readProjectSetup, retrySavedProjectSetup, sendProjectSetup,
  skipSavedProjectSetup, splitProjectLink, validateProjectDescription, validateProjectLinks, type ProjectSetupAnswers,
} from "@/lib/server/onboarding/project-setup";
import { hostSuppliesKeys } from "@/lib/server/settings/host-keys";
import { captureServerEvent } from "@/lib/server/shared/product-analytics";

/** `leave`: trying again doesn't help here, so the form offers the way into the console. */
export type ProjectSetupFormState = { error?: string; message?: string; saved?: boolean; leave?: boolean };

function goToWorkspace(showProgress = false): never {
  revalidatePath("/campaigns");
  revalidatePath("/onboarding");
  redirect(showProgress ? "/onboarding/progress" : "/campaigns", "replace");
}

/** A key that stopped working is put right on the setup screen, which says what is wrong. A host's keys aren't the owner's. */
function backToKeys(userId: string, code: string | undefined) {
  if (!keysRefused(code) || hostSuppliesKeys()) return;
  reopenAgentSetup(userId);
  redirect("/agent-setup?keys=refused", "replace");
}

/** One message for the single field, written for the way it was filled in. */
function linkError(value: unknown, errors: { websiteUrl?: string; githubUrl?: string }) {
  if (typeof value !== "string" || !value.trim()) return "Add your website or GitHub link, a few words about your business, or files.";
  if (errors.githubUrl) return "Use a GitHub repository link, such as github.com/owner/project.";
  return "That doesn’t look like a web address. Try yourbrand.com, or describe your business in a sentence.";
}

export async function submitProjectSetup(
  _previous: ProjectSetupFormState,
  form: FormData,
): Promise<ProjectSetupFormState> {
  const user = await requireUser();
  requireAgentSetup(user.id);
  const value = form.get("projectUrl");
  const attached = readProjectFiles(form.get("files"));
  if (!attached.ok) return { error: attached.error };
  const { files } = attached;
  // No link: the business described in the user's own words, or the files alone, start onboarding instead.
  const described = describesProject(value) ? validateProjectDescription(value) : undefined;
  if (described && !described.ok) return { error: described.error };
  const filesOnly = files.length > 0 && (typeof value !== "string" || !value.trim());
  let setup: ProjectSetupAnswers;
  if (filesOnly) setup = filesOnlySetup(files);
  else if (described) setup = described.setup;
  else {
    const links = validateProjectLinks(splitProjectLink(value));
    if (!links.ok) return { error: linkError(value, links.errors) };
    setup = links.setup;
  }
  if (files.length) setup = { ...setup, files };
  let delivery;
  try {
    delivery = await sendProjectSetup(user.id, setup);
  } catch (error) {
    console.error("Project setup failed", error instanceof Error ? error.name : "Unknown error");
    return { message: "Something went wrong while starting. Try again." };
  }
  if (!delivery.ok) {
    revalidatePath("/onboarding");
    backToKeys(user.id, delivery.code);
    return { saved: true, message: delivery.error, ...(delivery.code === "not_ready_commands" && { leave: true }) };
  }
  void captureServerEvent("onboarding_started", { start: filesOnly ? "files" : described ? "description" : "link", files: files.length, retried: false });
  goToWorkspace(true);
}

export async function retryProjectSetup(): Promise<{ error?: string }> {
  const user = await requireUser();
  requireAgentSetup(user.id);
  let result;
  try {
    result = await retrySavedProjectSetup(user.id);
  } catch (error) {
    console.error("Project setup retry failed", error instanceof Error ? error.name : "Unknown error");
    return { error: "Couldn’t retry project setup. Try again." };
  }
  if (result.error) {
    backToKeys(user.id, result.code);
    return { error: result.error };
  }
  const setup = readProjectSetup(user.id)?.setup;
  if (setup?.status === "done") {
    void captureServerEvent("onboarding_started", {
      start: setup.description ? "description" : setup.websiteUrl || setup.githubUrl ? "link" : "files", files: setup.files?.length ?? 0, retried: true,
    });
  }
  goToWorkspace(true);
}

/** Answers a prompt for the account's current saved setup run. */
export async function answerProjectSetupPrompt(input: unknown) {
  const user = await requireUser();
  requireAgentSetup(user.id);
  const handle = readProjectSetup(user.id)?.delivery?.runHandle;
  if (!handle) return "This project setup run is no longer available.";
  try {
    await answerAgentPrompt(user.id, handle, input, "default");
  } catch (error) {
    if (error instanceof AgentChatError) return error.message;
    console.error("Project setup response failed", error instanceof Error ? error.name : "Unknown error");
    return "Couldn’t send your response to project setup. Try again.";
  }
  void captureServerEvent("onboarding_question_answered");
}

export async function skipProjectSetup() {
  const user = await requireUser();
  requireAgentSetup(user.id);
  skipSavedProjectSetup(user.id);
  void captureServerEvent("onboarding_skipped");
  goToWorkspace();
}
