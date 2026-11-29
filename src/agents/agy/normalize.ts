import type { AgentEvent, PlanEntry, Question, ToolCallFields } from "../../core/events.ts";
import { pick } from "../../core/json.ts";
import type { EventNormalizer } from "../types.ts";

function planFromSteps(steps: unknown): PlanEntry[] | undefined {
  if (!Array.isArray(steps)) return undefined;
  const entries = steps.flatMap((step): PlanEntry[] => {
    const content = pick(step, "title");
    const status = pick(step, "status");
    if (typeof content !== "string") return [];
    if (status === "done" || status === "completed") return [{ content, status: "completed" }];
    if (status === "in_progress") return [{ content, status: "in_progress" }];
    return [{ content, status: "pending" }];
  });
  return entries.length > 0 ? entries : undefined;
}

/** agy prefixes command output with timestamps and the exit code, and uses CRLF line endings. */
export function parseCommandOutput(output: string): { text: string; exitCode?: number } {
  const normalized = output.replace(/\r\n/gu, "\n");
  const code = /Command exited with code (-?\d+)/u.exec(normalized)?.[1];
  const marker = "Command output:\n";
  const start = normalized.indexOf(marker);
  const text = (start === -1 ? normalized : normalized.slice(start + marker.length)).replace(/\n+$/u, "");
  return code === undefined ? { text } : { text, exitCode: Number(code) };
}

function commandFields(fields: ToolCallFields): ToolCallFields {
  const command = pick(fields.rawInput, "CommandLine");
  const description = pick(fields.rawInput, "toolSummary");
  const output = pick(fields.rawOutput, "output");
  const next: ToolCallFields = { ...fields };
  if (typeof command === "string") {
    next.summary = {
      label: "Bash",
      argument: command,
      ...(typeof description === "string" ? { description } : {}),
    };
  }
  if (typeof output === "string") {
    const parsed = parseCommandOutput(output);
    next.content = parsed.text ? [{ type: "text", text: parsed.text }] : [];
    if (parsed.exitCode !== undefined && next.summary) next.summary = { ...next.summary, exitCode: parsed.exitCode };
  }
  return next;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/**
 * agy's own tools with no ACP kind: `invoke_subagent` starts a subagent (Role, Prompt, TypeName),
 * `schedule` sets a timer to come back to something (DurationSeconds, Prompt), and `manage_task`
 * checks background tasks (Action, TaskId).
 */
/** `ask_question` input: `questions: [{ question, options: string[], is_multi_select }]`. */
function questionsFrom(input: unknown): Question[] | undefined {
  const list = pick(input, "questions");
  if (!Array.isArray(list)) return undefined;
  const questions = list.flatMap((entry): Question[] => {
    const question = text(pick(entry, "question"));
    const options = pick(entry, "options");
    if (!question || !Array.isArray(options)) return [];
    return [
      {
        question,
        options: options.filter((option): option is string => typeof option === "string").map((label) => ({ label })),
        multiSelect: pick(entry, "is_multi_select") === true,
      },
    ];
  });
  return questions.length > 0 ? questions : undefined;
}

/** The text agy streams after asking, which repeats the question and its options. */
function questionEcho(questions: readonly Question[]): string {
  return questions
    .map((q) => `\n${q.question}\n${q.options.map((option, index) => `- [${index + 1}] ${option.label}\n`).join("")}`)
    .join("");
}

/**
 * A document agy writes for the user (an "artifact", such as `implementation_plan.md` in plan mode):
 * `write_file` with `ArtifactMetadata` (`Summary`, `UserFacing`, `RequestFeedback`) and `Content`.
 * When agy asks for feedback, the user is offered to go ahead or keep planning.
 */
function artifactFields(fields: ToolCallFields): ToolCallFields | undefined {
  const meta = pick(fields.rawInput, "ArtifactMetadata");
  const content = pick(fields.rawInput, "Content");
  if (typeof meta !== "object" || meta === null || typeof content !== "string") return undefined;
  const path = text(pick(fields.rawInput, "TargetFile")) ?? fields.locations?.[0]?.path ?? fields.title ?? "";
  const name = path.split("/").at(-1) ?? path;
  const summary = text(pick(meta, "Summary"));
  const isPlan = /plan/iu.test(name);
  const questions =
    pick(meta, "RequestFeedback") === true
      ? [
          {
            question: isPlan ? "Implement this plan?" : `Is ${name} ready?`,
            options: [
              { label: isPlan ? "Yes, implement this plan" : "Yes, go ahead" },
              { label: isPlan ? "No, keep planning" : "No, keep working on it" },
            ],
            multiSelect: false,
          },
        ]
      : undefined;
  return {
    ...fields,
    summary: {
      label: isPlan ? "Plan" : "Document",
      argument: name,
      ...(summary ? { description: summary } : {}),
      document: { markdown: content },
      ...(questions ? { questions } : {}),
    },
  };
}

function agyToolFields(fields: ToolCallFields): ToolCallFields | undefined {
  const input = fields.rawInput;
  const artifact = artifactFields(fields);
  if (artifact) return artifact;
  const questions = questionsFrom(input);
  if (questions)
    return { ...fields, summary: { label: "Question", argument: questions[0]?.question ?? "", questions } };
  const role = text(pick(input, "Role"));
  const prompt = text(pick(input, "Prompt"));
  const title = fields.title ?? "";
  if (role && prompt && pick(input, "DurationSeconds") === undefined) {
    const type = text(pick(input, "TypeName"));
    return {
      ...fields,
      summary: {
        label: "Agent",
        argument: role,
        description: prompt,
        agent: { name: role, ...(type ? { type } : {}) },
      },
    };
  }
  const seconds = pick(input, "DurationSeconds");
  if (typeof seconds === "number" || /schedule/u.test(title)) {
    const argument = [typeof seconds === "number" ? `${seconds}s` : undefined, prompt].filter(Boolean).join(" · ");
    return { ...fields, summary: { label: "Schedule", ...(argument ? { argument } : {}) } };
  }
  const action = text(pick(input, "Action"));
  if (action && /manage_task/u.test(title)) {
    const task = text(pick(input, "TaskId"))?.split("/").at(-1);
    return { ...fields, summary: { label: "Task", argument: [action, task].filter(Boolean).join(" ") } };
  }
  return undefined;
}

const squash = (value: string) => value.replace(/\s+/gu, "");

export function createAgyNormalizer(): EventNormalizer {
  /** `update_steps` calls carry the plan; they are shown as the task list, not as tool rows. */
  const planCalls = new Set<string>();
  /** After `ask_question`, agy repeats the question as text; the question card shows it instead. */
  let echo: { expected: string; held: AgentEvent[]; seen: string } | undefined;
  const dropEcho = (event: AgentEvent): AgentEvent[] | undefined => {
    if (!echo) return undefined;
    if (event.type !== "message_chunk" || event.role !== "assistant") {
      // Anything else ends the echo; what was held back was all part of it.
      echo = undefined;
      return undefined;
    }
    const seen = squash(echo.seen + event.text);
    if (echo.expected.startsWith(seen)) {
      echo.seen += event.text;
      echo.held.push(event);
      if (seen === echo.expected) echo = undefined;
      return [];
    }
    const held = echo.held;
    echo = undefined;
    return [...held, event];
  };
  return (event: AgentEvent): AgentEvent[] => {
    // agy names the user's plan in the session response: `_meta.antigravity.tier.name`.
    if (event.type === "session_ready") {
      const tier = pick(event.meta, "antigravity", "tier", "name");
      return [typeof tier === "string" && tier ? { ...event, subscription: tier } : event];
    }
    const echoed = dropEcho(event);
    if (echoed) return echoed;
    if (event.type !== "tool_call" && event.type !== "tool_call_update") return [event];
    const plan = planFromSteps(pick(event.fields.rawInput, "steps"));
    if (plan || planCalls.has(event.id)) {
      planCalls.add(event.id);
      return plan ? [{ type: "plan", entries: plan }] : [];
    }
    if (event.fields.kind === "execute" || pick(event.fields.rawInput, "CommandLine") !== undefined) {
      return [{ ...event, fields: commandFields(event.fields) }];
    }
    const own = agyToolFields(event.fields);
    const questions = own?.summary?.questions;
    if (questions && event.fields.status === "pending")
      echo = { expected: squash(questionEcho(questions)), held: [], seen: "" };
    return own ? [{ ...event, fields: own }] : [event];
  };
}
