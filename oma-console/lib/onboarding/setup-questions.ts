/**
 * What OMA asks right after a campaign was picked, such as which video tool to use. The questions come from the campaign's
 * play. oma-agent keeps the answers, and changes the campaign's tools and its plan by them.
 */

import { z } from "zod";

const text = z.string().min(1);

export const setupQuestion = z.object({
  id: text, ask: text,
  /** Several options can be picked. */
  multiple: z.boolean(),
  /** Asked only once the answer to this earlier question, or to one of these, brings a tool, or is one of `only`. */
  after: z.union([z.string(), z.array(z.string()).min(1)]).optional(),
  only: z.array(z.string()).optional(),
  /** What OMA's research found out already, picked ahead for the owner to check. */
  suggested: z.array(z.string()),
  options: z.array(z.object({
    id: text, label: text,
    /** Excludes the others, such as "None". */
    alone: z.boolean(),
    /** Whether it stands for a tool to connect. */
    tool: z.boolean(),
    /** The app of OMA that picking it installs. */
    install: z.string().optional(),
  })).min(1),
});
export type SetupQuestion = z.infer<typeof setupQuestion>;

/** The picked options by question. One the owner left open has none. */
export const setupAnswers = z.record(z.string().max(64), z.array(z.string().max(64)).max(16));
export type SetupAnswers = z.infer<typeof setupAnswers>;

/** What the page opens with: the owner's own answers, and before they gave any, what the research suggests. */
export function openingAnswers({ questions = [], answers }: { questions?: SetupQuestion[]; answers?: SetupAnswers }): SetupAnswers {
  return answers ?? Object.fromEntries(questions.flatMap(({ id, suggested }) => suggested.length ? [[id, suggested]] : []));
}

/** The questions to ask now: one that follows others waits until an answer to one of them brings a tool, or is one of its `only`. */
export function askedQuestions(questions: SetupQuestion[], answers: SetupAnswers) {
  const asked: SetupQuestion[] = [];
  for (const question of questions) {
    const { after, only } = question;
    // One whose own first question isn't asked isn't asked either, whatever was picked there before.
    const earlier = asked.filter(({ id }) => after === id || (Array.isArray(after) && after.includes(id)));
    if (after === undefined || earlier.some((first) => first.options.some(({ id, tool }) => (only ? only.includes(id) : tool) && answers[first.id]?.includes(id)))) asked.push(question);
  }
  return asked;
}

/** The apps of OMA that the owner said yes to installing, by id. */
export function appsToInstall(questions: SetupQuestion[], answers: SetupAnswers) {
  return [...new Set(askedQuestions(questions, answers).flatMap(({ id, options }) =>
    options.flatMap(({ id: option, install }) => install && answers[id]?.includes(option) ? [install] : [])))];
}

/** The answers once an option was pressed. Pressing a picked one again leaves the question open. */
export function pressOption({ id, multiple, options }: SetupQuestion, answers: SetupAnswers, option: string): SetupAnswers {
  const picked = answers[id] ?? [];
  const alone = (key: string) => options.find((item) => item.id === key)?.alone;
  const next = picked.includes(option) ? picked.filter((key) => key !== option)
    : !multiple || alone(option) ? [option] : [...picked.filter((key) => !alone(key)), option];
  return { ...answers, [id]: next };
}

/** What is sent: the questions the owner saw and answered. */
export function givenAnswers(questions: SetupQuestion[], answers: SetupAnswers): SetupAnswers {
  return Object.fromEntries(askedQuestions(questions, answers).flatMap(({ id }) => answers[id]?.length ? [[id, answers[id]]] : []));
}
