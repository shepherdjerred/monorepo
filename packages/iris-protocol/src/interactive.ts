import { z } from "zod";

export const QuestionOptionSchema = z.object({
  id: z.string().min(1).max(64),
  label: z.string().min(1).max(120),
  description: z.string().max(240).optional(),
  recommended: z.boolean().default(false),
});
export type QuestionOption = z.infer<typeof QuestionOptionSchema>;

export const QuestionItemSchema = z.object({
  id: z.string().min(1).max(64),
  question: z.string().min(1).max(400),
  multiSelect: z.boolean().default(false),
  options: z.array(QuestionOptionSchema).min(2).max(8),
  allowOther: z.boolean().default(true),
});
export type QuestionItem = z.infer<typeof QuestionItemSchema>;

export const PendingQuestionSchema = z.object({
  id: z.string().min(1),
  sessionId: z.string().min(1),
  toolCallId: z.string().min(1),
  title: z.string().min(1).max(120).optional(),
  questions: z.array(QuestionItemSchema).min(1).max(6),
  createdAt: z.iso.datetime(),
});
export type PendingQuestion = z.infer<typeof PendingQuestionSchema>;

export const QuestionAnswerEntrySchema = z.object({
  questionId: z.string().min(1).max(64),
  selectedOptionIds: z.array(z.string().min(1).max(64)).max(8).default([]),
  otherText: z.string().max(1000).optional(),
});
export type QuestionAnswerEntry = z.infer<typeof QuestionAnswerEntrySchema>;

export const AnswerQuestionInputSchema = z.object({
  sessionId: z.string().min(1),
  questionId: z.string().min(1),
  skipped: z.boolean().default(false),
  answers: z.array(QuestionAnswerEntrySchema).max(6).default([]),
});
export type AnswerQuestionInput = z.infer<typeof AnswerQuestionInputSchema>;

export const PlanStepStatusSchema = z.enum([
  "pending",
  "in_progress",
  "done",
  "skipped",
  "failed",
]);
export type PlanStepStatus = z.infer<typeof PlanStepStatusSchema>;

export const PlanStepSchema = z.object({
  id: z.string().min(1).max(64),
  title: z.string().min(1).max(200),
  status: PlanStepStatusSchema,
  note: z.string().max(300).optional(),
});
export type PlanStep = z.infer<typeof PlanStepSchema>;

export const PlanStatusSchema = z.enum([
  "active",
  "awaiting_approval",
  "approved",
  "completed",
  "cancelled",
]);
export type PlanStatus = z.infer<typeof PlanStatusSchema>;

export const SessionPlanSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1).max(160),
  summary: z.string().max(500).optional(),
  status: PlanStatusSchema,
  steps: z.array(PlanStepSchema).min(1).max(20),
  updatedAt: z.iso.datetime(),
});
export type SessionPlan = z.infer<typeof SessionPlanSchema>;

export const PlanEditedStepSchema = z.object({
  id: z.string().min(1).max(64),
  title: z.string().min(1).max(200),
});
export type PlanEditedStep = z.infer<typeof PlanEditedStepSchema>;

export const RespondPlanInputSchema = z.object({
  sessionId: z.string().min(1),
  planId: z.string().min(1),
  action: z.enum(["approve", "reject"]),
  editedSteps: z.array(PlanEditedStepSchema).min(1).max(20).optional(),
  comment: z.string().max(1000).optional(),
});
export type RespondPlanInput = z.infer<typeof RespondPlanInputSchema>;

export const ResearchWorkerStatusSchema = z.enum(["running", "done", "error"]);
export type ResearchWorkerStatus = z.infer<typeof ResearchWorkerStatusSchema>;

export const ResearchWorkerStateSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1).max(120),
  modelId: z.string().min(1),
  status: ResearchWorkerStatusSchema,
  outFile: z.string().max(500).optional(),
  steps: z.number().int().nonnegative().default(0),
  sourcesCount: z.number().int().nonnegative().default(0),
  inputTokens: z.number().int().nonnegative().default(0),
  outputTokens: z.number().int().nonnegative().default(0),
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().optional(),
  error: z.string().max(500).optional(),
});
export type ResearchWorkerState = z.infer<typeof ResearchWorkerStateSchema>;

/** A repair of lost live text. It never includes message text. */
export const StreamRepairReportSchema = z.object({
  sessionId: z.string().min(1),
  reason: z.enum(["gap", "mismatch"]),
  localSeq: z.number().int().nonnegative(),
  serverSeq: z.number().int().nonnegative(),
  changedMessages: z.number().int().nonnegative(),
});

export type StreamRepairReport = z.infer<typeof StreamRepairReportSchema>;
