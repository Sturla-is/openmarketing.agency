/** Home's one question about OMA: that it was shown, closed or answered. */

"use server";

import { requireUser } from "@/lib/auth/dal";
import { captureServerEvent } from "@/lib/server/shared/product-analytics";
import { markSurvey } from "@/lib/server/settings/survey";
import { surveyScores, type SurveyAnswer } from "@/lib/settings/survey";

const answers = new Set<unknown>(["shown", "dismissed", ...surveyScores]);

export async function answerSurvey(answer: SurveyAnswer) {
  const user = await requireUser();
  if (!answers.has(answer)) return;
  const event = markSurvey(user.id, answer);
  if (event) void captureServerEvent(...event);
}
