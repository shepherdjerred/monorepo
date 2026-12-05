import { z } from "zod/v4";
import {
  AgentChatIdSchema,
  AgentChatProviderSchema,
  AgentChatSourceEpochSchema,
} from "./agent-chat.ts";
import { HttpAgentChatCommandSchema } from "./agent-chat-http.ts";

const PromptSchema = z.string().trim().min(1).max(4000);
export const ImessageActionSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("new"),
    provider: AgentChatProviderSchema,
    prompt: PromptSchema,
  }),
  z.strictObject({
    kind: z.literal("continue"),
    chatId: AgentChatIdSchema.optional(),
    prompt: PromptSchema,
  }),
  z.strictObject({ kind: z.literal("use"), chatId: AgentChatIdSchema }),
  z.strictObject({ kind: z.literal("list") }),
  z.strictObject({ kind: z.literal("help") }),
]);
export const ImessageCommandSchema = z.strictObject({
  messageId: z.string().min(1).max(200),
  conversationId: z.string().min(1).max(200),
  submittedAt: z.iso.datetime(),
  sourceSequence: z.number().int().positive(),
  sourceEpoch: AgentChatSourceEpochSchema,
  action: ImessageActionSchema,
});
export type ImessageCommand = z.infer<typeof ImessageCommandSchema>;
export const PreparedImessageCommandSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("turn"),
    command: HttpAgentChatCommandSchema,
  }),
  z.strictObject({
    kind: z.literal("message"),
    content: z.string().min(1).max(16_000),
  }),
]);
