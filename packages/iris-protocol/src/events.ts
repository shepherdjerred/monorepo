import { z } from "zod";
import { ApprovalDecisionSchema, ApprovalKindSchema } from "#src/approvals.ts";
import {
  PendingQuestionSchema,
  QuestionAnswerEntrySchema,
  ResearchWorkerStateSchema,
  SessionPlanSchema,
} from "#src/interactive.ts";
import {
  IrisMessageSchema,
  MessageMetadataSchema,
  ToolResultFieldsSchema,
  UiWidgetFieldsSchema,
} from "#src/messages.ts";

const EventBaseSchema = z.object({
  seq: z.number().int().positive(),
  eventId: z.string().min(1),
  sessionId: z.string().min(1),
  streamId: z.string().optional(),
  timestamp: z.iso.datetime(),
});

export const StreamEventSchema = z.discriminatedUnion("type", [
  EventBaseSchema.extend({
    type: z.literal("message_created"),
    message: IrisMessageSchema,
  }),
  EventBaseSchema.extend({
    type: z.literal("run_started"),
    messageId: z.string().min(1),
    modelId: z.string().min(1),
  }),
  EventBaseSchema.extend({
    type: z.literal("step_start"),
    messageId: z.string().min(1),
    partId: z.string().min(1),
    stepIndex: z.number().int().nonnegative(),
  }),
  EventBaseSchema.extend({
    type: z.literal("step_finish"),
    messageId: z.string().min(1),
    stepIndex: z.number().int().nonnegative(),
  }),
  EventBaseSchema.extend({
    type: z.literal("step_reset"),
    messageId: z.string().min(1),
    stepIndex: z.number().int().nonnegative(),
  }),
  EventBaseSchema.extend({
    type: z.literal("text_delta"),
    messageId: z.string().min(1),
    partId: z.string().min(1),
    delta: z.string(),
    done: z.boolean().default(false),
  }),
  EventBaseSchema.extend({
    type: z.literal("reasoning_delta"),
    messageId: z.string().min(1),
    partId: z.string().min(1),
    delta: z.string(),
    done: z.boolean().default(false),
  }),
  EventBaseSchema.extend({
    type: z.literal("tool_input_delta"),
    messageId: z.string().min(1),
    partId: z.string().min(1),
    toolCallId: z.string().min(1),
    toolName: z.string().min(1),
    rawDelta: z.string(),
    inputEncoding: z.enum(["json", "text"]).default("json"),
  }),
  EventBaseSchema.extend({
    type: z.literal("tool_call"),
    messageId: z.string().min(1),
    partId: z.string().min(1),
    toolCallId: z.string().min(1),
    toolName: z.string().min(1),
    summary: z.string().optional(),
    input: z.record(z.string(), z.unknown()),
  }),
  EventBaseSchema.extend({
    type: z.literal("tool_live_chunk"),
    messageId: z.string().min(1),
    toolCallId: z.string().min(1),
    stream: z.enum(["stdout", "stderr"]),
    chunk: z.string(),
    transient: z.literal(true).default(true),
  }),
  EventBaseSchema.extend(ToolResultFieldsSchema.shape).extend({
    type: z.literal("tool_result"),
    messageId: z.string().min(1),
    toolCallId: z.string().min(1),
    state: z.enum(["output_available", "output_error", "output_denied"]),
  }),
  EventBaseSchema.extend({
    type: z.literal("file_attached"),
    messageId: z.string().min(1),
    partId: z.string().min(1),
    blobRef: z.string().min(1),
    name: z.string().min(1),
    mediaType: z.string().min(1),
    sizeBytes: z.number().int().nonnegative(),
    caption: z.string().optional(),
  }),
  EventBaseSchema.extend({
    type: z.literal("source_url"),
    messageId: z.string().min(1),
    partId: z.string().min(1),
    url: z.url(),
    title: z.string().optional(),
  }),
  EventBaseSchema.extend(UiWidgetFieldsSchema.shape).extend({
    type: z.literal("ui_widget_patch"),
    messageId: z.string().min(1),
    partId: z.string().min(1),
  }),
  EventBaseSchema.extend({
    type: z.literal("ui_state_patch"),
    messageId: z.string().min(1),
    widgetId: z.string().min(1),
    patch: z.record(z.string(), z.unknown()),
  }),
  EventBaseSchema.extend({
    type: z.literal("approval_requested"),
    approvalId: z.string().min(1),
    messageId: z.string().optional(),
    toolCallId: z.string().optional(),
    kind: ApprovalKindSchema,
    summary: z.string().min(1),
    scopeKey: z.string().min(1),
    details: z.record(z.string(), z.unknown()),
    externalApprovalUrl: z.url().optional(),
  }),
  EventBaseSchema.extend({
    type: z.literal("approval_resolved"),
    approvalId: z.string().min(1),
    messageId: z.string().optional(),
    toolCallId: z.string().optional(),
    decision: ApprovalDecisionSchema,
    scopeKey: z.string().optional(),
  }),
  EventBaseSchema.extend({
    type: z.literal("message_metadata"),
    messageId: z.string().min(1),
    metadata: MessageMetadataSchema,
  }),
  EventBaseSchema.extend({
    type: z.literal("steer_queued"),
    steerId: z.string().min(1),
    text: z.string(),
    transient: z.literal(true).default(true),
  }),
  EventBaseSchema.extend({
    type: z.literal("steer_cancelled"),
    steerId: z.string().min(1),
    transient: z.literal(true).default(true),
  }),
  EventBaseSchema.extend({
    type: z.literal("turn_steered"),
    previousAssistantMessageId: z.string().min(1),
    userMessage: IrisMessageSchema,
    nextAssistantMessage: IrisMessageSchema,
  }),
  EventBaseSchema.extend({
    type: z.literal("run_completed"),
    messageId: z.string().min(1),
    metadata: MessageMetadataSchema.optional(),
    followUpPending: z.boolean().optional(),
  }),
  EventBaseSchema.extend({
    type: z.literal("run_aborted"),
    messageId: z.string().min(1),
    reason: z.string().optional(),
  }),
  EventBaseSchema.extend({
    type: z.literal("run_error"),
    messageId: z.string().min(1),
    errorText: z.string(),
  }),
  EventBaseSchema.extend({
    type: z.literal("session_title_updated"),
    title: z.string().min(1),
  }),
  EventBaseSchema.extend({
    type: z.literal("context_updated"),
    action: z.enum(["removed", "cleared", "compacted"]),
    removedCount: z.number().int().nonnegative(),
    remainingCount: z.number().int().nonnegative(),
    estimatedTokens: z.number().int().nonnegative(),
  }),
  EventBaseSchema.extend({
    type: z.literal("question_requested"),
    question: PendingQuestionSchema,
  }),
  EventBaseSchema.extend({
    type: z.literal("question_answered"),
    questionId: z.string().min(1),
    skipped: z.boolean().default(false),
    answers: z.array(QuestionAnswerEntrySchema).default([]),
  }),
  EventBaseSchema.extend({
    type: z.literal("plan_updated"),
    plan: SessionPlanSchema,
  }),
  EventBaseSchema.extend({
    type: z.literal("plan_responded"),
    planId: z.string().min(1),
    action: z.enum(["approve", "reject"]),
    comment: z.string().optional(),
  }),
  EventBaseSchema.extend({
    type: z.literal("research_worker_updated"),
    worker: ResearchWorkerStateSchema,
  }),
  EventBaseSchema.extend({
    type: z.literal("resync_required"),
    reason: z.string(),
  }),
]);

export type StreamEvent = z.infer<typeof StreamEventSchema>;
