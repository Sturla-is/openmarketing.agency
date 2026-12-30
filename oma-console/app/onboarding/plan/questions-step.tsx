/**
 * What OMA asks right after the campaign was picked: a row for each question with its options to press. Going on saves
 * them, and coming back opens them again. Once the owner went on, the ones they answered stay in the chat as they were.
 */

"use client";

import { useId } from "react";

import { askedQuestions, pressOption, type SetupAnswers, type SetupQuestion } from "@/lib/onboarding/setup-questions";

export function QuestionsStep({ questions, answers, done, onChange }: {
  questions: SetupQuestion[]; answers: SetupAnswers;
  /** The person went on, so this shows what they picked. */
  done: boolean;
  onChange: (answers: SetupAnswers) => void;
}) {
  const id = useId();
  const rows = askedQuestions(questions, answers).filter((question) => !done || answers[question.id]?.length);
  return (
    <>
      <p>A few quick questions, so your campaign only uses tools you have or want.{!done && " Leave one open if you’re not sure."}</p>
      {rows.length > 0 && (
        <div className="fc-questions">
          {rows.map((question) => (
            <div key={question.id} role="group" aria-labelledby={`${id}-${question.id}`}>
              <p id={`${id}-${question.id}`}>{question.ask}{question.multiple && !done && <small> Pick all that fit.</small>}</p>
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
    </>
  );
}
