import { z } from "zod";

export const MessageRoleSchema = z.enum(["user", "assistant", "system"]);
export type MessageRole = z.infer<typeof MessageRoleSchema>;

export const MessageStatusSchema = z.enum([
  "sending",
  "streaming",
  "complete",
  "aborted",
  "error",
]);
export type MessageStatus = z.infer<typeof MessageStatusSchema>;

export const MessageSourceSchema = z.enum([
  "web",
  "ios",
  "imessage",
  "heartbeat",
  "ui_action",
  "import",
]);
export type MessageSource = z.infer<typeof MessageSourceSchema>;

export const ToolPartStateSchema = z.enum([
  "input_streaming",
  "input_available",
  "approval_requested",
  "approval_responded",
  "output_available",
  "output_error",
  "output_denied",
]);
export type ToolPartState = z.infer<typeof ToolPartStateSchema>;

export const TextPartSchema = z.object({
  type: z.literal("text"),
  partId: z.string().min(1),
  text: z.string(),
  state: z.enum(["streaming", "done"]).default("done"),
});
export type TextPart = z.infer<typeof TextPartSchema>;

export const ReasoningPartSchema = z.object({
  type: z.literal("reasoning"),
  partId: z.string().min(1),
  text: z.string(),
  state: z.enum(["streaming", "done"]).default("done"),
});
export type ReasoningPart = z.infer<typeof ReasoningPartSchema>;

export const FilePartSchema = z.object({
  type: z.literal("file"),
  partId: z.string().min(1),
  name: z.string().min(1),
  mediaType: z.string().min(1),
  blobRef: z.string().min(1),
  sizeBytes: z.number().int().nonnegative(),
  caption: z.string().optional(),
});
export type FilePart = z.infer<typeof FilePartSchema>;

export const SourceUrlPartSchema = z.object({
  type: z.literal("source_url"),
  partId: z.string().min(1),
  url: z.url(),
  title: z.string().optional(),
});
export type SourceUrlPart = z.infer<typeof SourceUrlPartSchema>;

export const StepStartPartSchema = z.object({
  type: z.literal("step_start"),
  partId: z.string().min(1),
  stepIndex: z.number().int().nonnegative(),
});
export type StepStartPart = z.infer<typeof StepStartPartSchema>;

export const ToolResultFieldsSchema = z.object({
  preview: z.string().optional(),
  outputBlobRef: z.string().optional(),
  truncatedBytes: z.number().int().nonnegative().default(0),
  exitCode: z.number().int().optional(),
  /** Display-safe error shown in UI; kept separate from modelErrorText so Anthropic thinking stays valid. */
  uiErrorText: z.string().optional(),
  modelErrorText: z.string().optional(),
  durationMs: z.number().int().nonnegative().optional(),
});

export const ToolPartSchema = ToolResultFieldsSchema.extend({
  type: z.literal("tool"),
  partId: z.string().min(1),
  toolCallId: z.string().min(1),
  toolName: z.string().min(1),
  summary: z.string().optional(),
  state: ToolPartStateSchema,
  input: z.record(z.string(), z.unknown()).optional(),
  rawInput: z.string().optional(),
  inputEncoding: z.enum(["json", "text"]).optional(),
  approvalId: z.string().optional(),
  externalApprovalUrl: z.url().optional(),
});
export type ToolPart = z.infer<typeof ToolPartSchema>;

export const UiWidgetFieldsSchema = z.object({
  widgetId: z.string().min(1),
  revision: z.number().int().positive(),
  status: z.enum(["streaming", "ready", "error"]),
  sourceCode: z.string(),
  compiledCode: z.string().optional(),
  fallbackMarkdown: z.string(),
  errorMessage: z.string().optional(),
});

export const UiWidgetPartSchema = UiWidgetFieldsSchema.extend({
  type: z.literal("ui_widget"),
  partId: z.string().min(1),
  persistedState: z.record(z.string(), z.unknown()).optional(),
});
export type UiWidgetPart = z.infer<typeof UiWidgetPartSchema>;

export const MessagePartSchema = z.discriminatedUnion("type", [
  TextPartSchema,
  ReasoningPartSchema,
  FilePartSchema,
  SourceUrlPartSchema,
  StepStartPartSchema,
  ToolPartSchema,
  UiWidgetPartSchema,
]);
export type MessagePart = z.infer<typeof MessagePartSchema>;

export const MessageMetadataSchema = z.object({
  modelId: z.string().optional(),
  provider: z.string().optional(),
  reasoningEffort: z.string().optional(),
  inputTokens: z.number().int().nonnegative().optional(),
  outputTokens: z.number().int().nonnegative().optional(),
  cachedInputTokens: z.number().int().nonnegative().optional(),
  cacheWriteTokens: z.number().int().nonnegative().optional(),
  reasoningTokens: z.number().int().nonnegative().optional(),
  costUsd: z.number().nonnegative().optional(),
  billingMode: z.enum(["api", "subscription"]).optional(),
  xlSurcharge: z.boolean().optional(),
  durationMs: z.number().int().nonnegative().optional(),
  promotedToSessionId: z.string().optional(),
  promotedToTitle: z.string().optional(),
  priority: z.enum(["priority", "other"]).optional(),
  contextEditedByModel: z.boolean().optional(),
  compacted: z.boolean().optional(),
});
export type MessageMetadata = z.infer<typeof MessageMetadataSchema>;

export const IrisMessageSchema = z.object({
  id: z.string().min(1),
  localKey: z.string().min(1),
  clientTempId: z.string().optional(),
  sessionId: z.string().min(1),
  parentMessageId: z.string().nullable().default(null),
  role: MessageRoleSchema,
  source: MessageSourceSchema.default("web"),
  status: MessageStatusSchema.default("complete"),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  seq: z.number().int().nonnegative().nullable().default(null),
  parts: z.array(MessagePartSchema),
  metadata: MessageMetadataSchema.optional(),
  errorText: z.string().optional(),
});
export type IrisMessage = z.infer<typeof IrisMessageSchema>;
