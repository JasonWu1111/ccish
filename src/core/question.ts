/** A question the agent asks the user, with the choices it offers. */
export interface Question {
  question: string;
  /** Short title for the question's tab, when the agent gives one. */
  header?: string;
  options: { label: string; description?: string }[];
  multiSelect: boolean;
}

export interface Answer {
  question: string;
  answer: string;
}

const LEAD = "My answers to your questions:";

/** The message that carries the user's answers back to the agent. */
export function formatAnswers(answers: readonly Answer[]): string {
  return [LEAD, ...answers.map((entry) => `· ${entry.question} → ${entry.answer}`)].join("\n");
}

/** Reads back a message made by `formatAnswers`, as replayed session history shows it. */
export function parseAnswers(text: string): Answer[] | undefined {
  if (!text.startsWith(LEAD)) return undefined;
  const answers = text
    .slice(LEAD.length)
    .split("\n")
    .flatMap((line): Answer[] => {
      const match = /^· (.*) → (.*)$/u.exec(line);
      return match ? [{ question: match[1] ?? "", answer: match[2] ?? "" }] : [];
    });
  return answers.length > 0 ? answers : undefined;
}
