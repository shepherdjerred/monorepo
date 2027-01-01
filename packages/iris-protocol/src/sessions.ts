import { z } from "zod";
import { MessageSourceSchema } from "#src/messages.ts";

export const SessionKindSchema = z.enum(["home", "topic"]);
export type SessionKind = z.infer<typeof SessionKindSchema>;

export const ModelTierSchema = z.enum(["fast", "deep"]);
export type ModelTier = z.infer<typeof ModelTierSchema>;

export const ReasoningEffortTierSchema = z.enum([
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);
export type ReasoningEffortTier = z.infer<typeof ReasoningEffortTierSchema>;

export const SessionReasoningEffortSchema = z.enum([
  "auto",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);
export type SessionReasoningEffort = z.infer<
  typeof SessionReasoningEffortSchema
>;

export const ResearchModeSchema = z.enum(["off", "quick", "standard", "deep"]);
export type ResearchMode = z.infer<typeof ResearchModeSchema>;

export const ExternalChatSourceSchema = z.enum(["chatgpt", "claude", "gemini"]);
export type ExternalChatSource = z.infer<typeof ExternalChatSourceSchema>;

export const TagColorSchema = z
  .string()
  .trim()
  .regex(/^#[0-9a-f]{6}$/iu, "Tag color must be a 6-digit hex color");

export const TagSchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1).max(40),
  color: TagColorSchema,
  createdAt: z.iso.datetime(),
});
export type Tag = z.infer<typeof TagSchema>;

export const CreateTagInputSchema = z.object({
  name: z.string().trim().min(1).max(40),
  color: TagColorSchema,
});
export type CreateTagInput = z.infer<typeof CreateTagInputSchema>;

export const UpdateTagInputSchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1).max(40).optional(),
  color: TagColorSchema.optional(),
});
export type UpdateTagInput = z.infer<typeof UpdateTagInputSchema>;

export const SetSessionTagsInputSchema = z.object({
  sessionId: z.string().min(1),
  tagIds: z.array(z.string().min(1)).max(24),
});
export type SetSessionTagsInput = z.infer<typeof SetSessionTagsInputSchema>;

export const ModelOptionSchema = z.object({
  id: z.string().min(1),
  provider: z.enum(["openai", "anthropic", "google"]),
  displayName: z.string().min(1),
  description: z.string(),
  tier: ModelTierSchema,
  contextWindow: z.number().int().positive(),
  xlThresholdTokens: z.number().int().positive().optional(),
  xlInputMultiplier: z.number().positive().optional(),
  xlOutputMultiplier: z.number().positive().optional(),
  inputUsdPerMillion: z.number().nonnegative().optional(),
  outputUsdPerMillion: z.number().nonnegative().optional(),
  effortTiers: z.array(ReasoningEffortTierSchema).optional(),
  supportsWebSearch: z.boolean().default(false),
  supportsReasoningSummaries: z.boolean().default(true),
});
export type ModelOption = z.infer<typeof ModelOptionSchema>;

export const SessionMetaSchema = z.object({
  id: z.string().min(1),
  kind: SessionKindSchema,
  title: z.string().min(1),
  slug: z.string().min(1),
  modelId: z.string().min(1),
  modelTier: ModelTierSchema.default("deep"),
  reasoningEffort: SessionReasoningEffortSchema.default("auto"),
  researchMode: ResearchModeSchema.default("off"),
  webSearchEnabled: z.boolean().default(true),
  pinned: z.boolean().default(false),
  archivedAt: z.iso.datetime().nullable().default(null),
  ephemeral: z.boolean().default(false),
  executionTargetId: z.string().default("jobs-local"),
  activeStreamId: z.string().nullable().default(null),
  pendingApprovalCount: z.number().int().nonnegative().default(0),
  lastSeq: z.number().int().nonnegative().default(0),
  unreadCount: z.number().int().nonnegative().default(0),
  lastReadSeq: z.number().int().nonnegative().default(0),
  externalSource: ExternalChatSourceSchema.optional(),
  externalId: z.string().min(1).optional(),
  importedAt: z.iso.datetime().optional(),
  tagIds: z.array(z.string().min(1)).default([]),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type SessionMeta = z.infer<typeof SessionMetaSchema>;

export const AttachmentInputSchema = z.object({
  name: z.string().min(1),
  mediaType: z.string().min(1),
  blobRef: z.string().min(1).optional(),
  sizeBytes: z.number().int().nonnegative().optional(),
  dataBase64: z.string().min(1).optional(),
});
export type AttachmentInput = z.infer<typeof AttachmentInputSchema>;

export const SendMessageInputSchema = z.object({
  sessionId: z.string().min(1),
  text: z.string(),
  clientTempId: z.string().min(1),
  parentMessageId: z.string().nullable().optional(),
  modelId: z.string().min(1).optional(),
  source: MessageSourceSchema.default("web"),
  steer: z.boolean().default(false),
  attachments: z.array(AttachmentInputSchema).optional(),
  actionPayload: z.record(z.string(), z.unknown()).optional(),
});
export type SendMessageInput = z.infer<typeof SendMessageInputSchema>;

export const RegenerateInputSchema = z.object({
  sessionId: z.string().min(1),
  userMessageId: z.string().min(1),
  modelId: z.string().min(1).optional(),
});
export type RegenerateInput = z.infer<typeof RegenerateInputSchema>;

export const StopRunInputSchema = z.object({
  sessionId: z.string().min(1),
  activeStreamId: z.string().min(1),
});
export type StopRunInput = z.infer<typeof StopRunInputSchema>;

export const CreateTopicInputSchema = z.object({
  title: z.string().min(1).max(160).optional(),
  modelId: z.string().min(1).optional(),
  modelTier: ModelTierSchema.optional(),
  ephemeral: z.boolean().default(false),
  seedMessage: z.string().optional(),
  promotedFromMessageId: z.string().optional(),
});
export type CreateTopicInput = z.infer<typeof CreateTopicInputSchema>;
