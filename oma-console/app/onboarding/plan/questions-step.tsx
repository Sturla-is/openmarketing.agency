/**
 * What OMA asks right after the campaign was picked: a row for each question with its options to press. Going on saves
 * them, and coming back opens them again. Once the owner went on, the ones they answered stay in the chat as they were.
 */

"use client";

import { useId } from "react";

import { ToolLogo } from "@/components/campaigns/tool-logo";
import { askedApp } from "@/lib/apps/own-apps";
import { appsToInstall, askedQuestions, pressOption, type SetupAnswers, type SetupQuestion } from "@/lib/onboarding/setup-questions";

import { AppInstalls } from "./app-installs";

export function QuestionsStep({ questions, answers, done, saved = false, installing = false, onChange }: {
  questions: SetupQuestion[]; answers: SetupAnswers;
  /** The person went on, so this shows what they picked. */
  done: boolean;
  /** What they picked is saved, so the apps they said yes to can be installed. */
  saved?: boolean;
  /** They answered on this page just now, so the installs start without another press. */
  installing?: boolean;
  onChange: (answers: SetupAnswers) => void;
}) {
  const id = useId();
  const apps = done && saved ? appsToInstall(questions, answers) : [];
  const rows = askedQuestions(questions, answers).filter((question) => !done || answers[question.id]?.length);
  return (
    <>
      <p>A few quick questions, so your campaign only uses tools you have or want.{!done && " Leave one open if you’re not sure."}</p>
      {rows.length > 0 && (
        <div className="fc-questions">
          {rows.map((question) => (
            <div key={question.id} role="group" aria-labelledby={`${id}-${question.id}`}>
              <Ask id={`${id}-${question.id}`} question={question} done={done} />
              <div>
                {question.options.map((option) => (
                  <button key={option.id} type="button" className="fc-answer" disabled={done} aria-pressed={Boolean(answers[question.id]?.includes(option.id))}
                    onClick={() => onChange(pressOption(question, answers, option.id))}>{option.label}</button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
      {apps.length > 0 && <AppInstalls apps={apps} start={installing} />}
    </>
  );
}

/** The question. One that offers to install an app shows its logo and its name in bold. */
function Ask({ id, question: { ask, multiple, options }, done }: { id: string; question: SetupQuestion; done: boolean }) {
  const app = askedApp(ask, options);
  return (
    <p id={id}>
      {app ? <>
        {app.before}
        <span className="fc-ask-app"><ToolLogo row={{ id: app.id, name: app.name, composio: null }} letterClass="fc-ask-letter" /><strong>{app.name}</strong></span>
        {app.after}
      </> : ask}
      {multiple && !done && <small> Pick all that fit.</small>}
    </p>
  );
}
