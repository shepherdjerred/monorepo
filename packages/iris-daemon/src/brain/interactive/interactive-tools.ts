import {
  PlanStepSchema,
  QuestionItemSchema,
  type QuestionAnswerEntry,
  type QuestionItem,
} from "@shepherdjerred/iris-protocol/interactive";
import { tool, type ToolSet } from "ai";
import { z } from "zod";
import {
  appendToolCallEvent,
  appendToolResultEvent,
  type SessionToolContext,
} from "#src/brain/bash-tool.ts";
import type { InteractiveCoordinator } from "#src/brain/interactive/interactive-coordinator.ts";
import type {
  AskQuestionResult,
  UpdatePlanResult,
} from "#src/brain/interactive/plan-storage.ts";

const ASK_USER_DESCRIPTION =
  "Ask Jerred 1–6 concise clarifying questions via an inline structured question card above the composer whenever a task is ambiguous or has 2+ materially different directions before executing. Provide 2–8 options per question (mark one `recommended: true` when applicable); each question also supports free-text `Other` by default.";

const UPDATE_PLAN_DESCRIPTION =
  "Publish or update a live collapsible plan checklist (`title`, optional `summary`, `steps: [{ id, title, status, note? }]`) backed by `$IRIS_SCRATCH/plan.json` and `$IRIS_SCRATCH/plan.md`. Pass `awaitApproval: true` to pause execution so Jerred can review, edit step titles, or approve/reject the plan before you proceed.";

export const AskUserInputSchema = z.object({
  title: z
    .string()
    .min(1)
    .max(120)
    .optional()
    .describe("Optional short card heading (e.g. 'Clarify scope')."),
  questions: z
    .array(QuestionItemSchema)
    .min(1)
    .max(6)
    .describe(
      "1–6 concise questions with 2–8 options each (mark one option `recommended: true` when applicable).",
    ),
});
export type AskUserInput = z.infer<typeof AskUserInputSchema>;

export const UpdatePlanInputSchema = z.object({
  title: z.string().min(1).max(160).describe("Short plan title."),
  summary: z
    .string()
    .max(500)
    .optional()
    .describe("Optional one-sentence overview of the plan."),
  steps: z
    .array(PlanStepSchema)
    .min(1)
    .max(20)
    .describe(
      "Ordered plan steps with stable ids, concise titles, status, and optional notes.",
    ),
  awaitApproval: z
    .boolean()
    .optional()
    .describe(
      "Set true to pause until Jerred approves, edits steps, or rejects the plan.",
    ),
});
export type UpdatePlanInput = z.infer<typeof UpdatePlanInputSchema>;

type EnrichedAnswer = QuestionAnswerEntry & {
  readonly question?: string;
  readonly selectedLabels: readonly string[];
};

function enrichQuestionAnswers(
  questions: readonly QuestionItem[],
  answers: readonly QuestionAnswerEntry[],
): readonly EnrichedAnswer[] {
  const byId = new Map(questions.map((item) => [item.id, item]));
  return answers.map((entry) => {
    const question = byId.get(entry.questionId);
    const labelByOptionId = new Map(
      (question?.options ?? []).map((opt) => [opt.id, opt.label]),
    );
    const selectedLabels = entry.selectedOptionIds.map(
      (optId) => labelByOptionId.get(optId) ?? optId,
    );
    return {
      ...entry,
      ...(question === undefined ? {} : { question: question.question }),
      selectedLabels,
    };
  });
}

function formatAnswersPreview(answers: readonly EnrichedAnswer[]): string {
  if (answers.length === 0) return "Answered (no selections).";
  return answers
    .map((entry) => {
      const parts = [...entry.selectedLabels];
      const other = entry.otherText?.trim();
      if (other !== undefined && other !== "") parts.push(`Other: ${other}`);
      const label = entry.question ?? entry.questionId;
      return `${label} -> ${parts.join(", ") || "(empty)"}`;
    })
    .join("\n");
}

function summarizeAskCall(args: AskUserInput): string {
  if (args.title !== undefined && args.title.trim() !== "") {
    return `Asked: ${args.title.trim().slice(0, 64)}`;
  }
  const first = args.questions[0]?.question.trim();
  if (first !== undefined && first !== "" && args.questions.length === 1) {
    return `Asked: ${first.slice(0, 64)}`;
  }
  return `Asked ${String(args.questions.length)} clarifying questions`;
}

function formatAskResultPreview(
  result: AskQuestionResult,
  enriched: readonly EnrichedAnswer[],
): string {
  if (result.status === "answered") return formatAnswersPreview(enriched);
  if (result.status === "skipped") return "User skipped the questions.";
  if (result.status === "timeout") return "Timed out waiting for answers.";
  return `Cancelled (${result.reason}).`;
}

function formatPlanResultPreview(result: UpdatePlanResult): string {
  const doneCount = result.plan.steps.filter(
    (step) => step.status === "done",
  ).length;
  const total = result.plan.steps.length;
  if (result.status === "updated") {
    return `Updated plan (${String(doneCount)}/${String(total)} done): ${result.plan.title}`;
  }
  if (result.status === "approved") {
    const suffix =
      result.comment !== undefined && result.comment.trim() !== ""
        ? `: ${result.comment.trim()}`
        : "";
    return `Plan approved (${String(total)} steps)${suffix}`;
  }
  if (result.status === "rejected") {
    const suffix =
      result.comment !== undefined && result.comment.trim() !== ""
        ? `: ${result.comment.trim()}`
        : "";
    return `Plan rejected${suffix}`;
  }
  if (result.status === "timeout") return "Plan approval timed out.";
  return `Plan approval cancelled (${result.reason}).`;
}

async function appendInteractiveToolResult(opts: {
  readonly ctx: SessionToolContext;
  readonly callId: string;
  readonly preview: string;
  readonly timedOut: boolean;
  readonly startedAt: number;
}): Promise<void> {
  await appendToolResultEvent({
    ctx: opts.ctx,
    callId: opts.callId,
    state: opts.timedOut ? "output_error" : "output_available",
    preview: opts.preview,
    truncatedBytes: 0,
    exitCode: opts.timedOut ? 1 : 0,
    ...(opts.timedOut ? { errorText: opts.preview } : {}),
    durationMs: Date.now() - opts.startedAt,
  });
}

async function executeAskUser(
  ctx: SessionToolContext,
  interactive: InteractiveCoordinator,
  args: AskUserInput,
  callId: string,
) {
  await appendToolCallEvent({
    ctx,
    callId,
    toolName: "ask_user",
    summary: summarizeAskCall(args),
    input: args,
  });
  const started = Date.now();
  const result = await interactive.askQuestion({
    store: ctx.store,
    sessionId: ctx.session.id,
    streamId: ctx.streamId,
    toolCallId: callId,
    ...(args.title === undefined ? {} : { title: args.title }),
    questions: args.questions,
    signal: ctx.signal,
  });
  const enriched =
    result.status === "answered"
      ? enrichQuestionAnswers(args.questions, result.answers)
      : [];
  const preview = formatAskResultPreview(result, enriched);
  await appendInteractiveToolResult({
    ctx,
    callId,
    preview,
    timedOut: result.status === "timeout",
    startedAt: started,
  });

  if (result.status === "answered") {
    return { status: "answered" as const, answers: enriched };
  }
  return result;
}

async function executeUpdatePlan(
  ctx: SessionToolContext,
  interactive: InteractiveCoordinator,
  args: UpdatePlanInput,
  callId: string,
) {
  const doneCount = args.steps.filter((step) => step.status === "done").length;
  const summary =
    args.awaitApproval === true
      ? `Plan (awaiting approval): ${args.title.slice(0, 56)}`
      : `Plan (${String(doneCount)}/${String(args.steps.length)}): ${args.title.slice(0, 56)}`;
  await appendToolCallEvent({
    ctx,
    callId,
    toolName: "update_plan",
    summary,
    input: args,
  });
  const started = Date.now();
  const result = await interactive.updatePlan({
    store: ctx.store,
    sessionId: ctx.session.id,
    streamId: ctx.streamId,
    title: args.title,
    ...(args.summary === undefined ? {} : { summary: args.summary }),
    steps: args.steps,
    ...(args.awaitApproval === undefined
      ? {}
      : { awaitApproval: args.awaitApproval }),
    signal: ctx.signal,
  });
  const preview = formatPlanResultPreview(result);
  await appendInteractiveToolResult({
    ctx,
    callId,
    preview,
    timedOut: result.status === "timeout",
    startedAt: started,
  });
  return {
    ...result,
    planPaths: { json: "plan.json", markdown: "plan.md" },
  };
}

export function createInteractiveRuntimeTools(opts: {
  readonly ctx: SessionToolContext;
  readonly interactive: InteractiveCoordinator;
}): ToolSet {
  return {
    ask_user: tool({
      description: ASK_USER_DESCRIPTION,
      inputSchema: AskUserInputSchema,
      execute: (args, options) =>
        executeAskUser(opts.ctx, opts.interactive, args, options.toolCallId),
    }),
    update_plan: tool({
      description: UPDATE_PLAN_DESCRIPTION,
      inputSchema: UpdatePlanInputSchema,
      execute: (args, options) =>
        executeUpdatePlan(opts.ctx, opts.interactive, args, options.toolCallId),
    }),
  };
}
