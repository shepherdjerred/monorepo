import { z } from "zod";
import { FINDING_IDENTIFIER_PATTERN } from "#shared/contract.ts";

export const ResolveFindingRefResultSchema = z.object({
  findingId: z.string(),
  identifier: z.string().regex(FINDING_IDENTIFIER_PATTERN),
  projectSlug: z.string(),
  path: z.string().min(1),
});
export type ResolveFindingRefResult = z.infer<
  typeof ResolveFindingRefResultSchema
>;

const MENTION_KINDS = ["tracker-issue", "forum-thread", "incident"] as const;
const MENTION_REASONS = ["relation", "link", "mention"] as const;
const MENTION_SOURCE_STATES = ["ok", "unavailable"] as const;

const FindingMentionItemSchema = z.object({
  identifier: z.string().min(1),
  kind: z.enum(MENTION_KINDS),
  title: z.string(),
  status: z.string(),
  url: z.url(),
  updatedAt: z.iso.datetime(),
  reasons: z.array(z.enum(MENTION_REASONS)).min(1),
  snippet: z.string().nullable(),
});

const FindingMentionSourceSchema = z.object({
  source: z.string().min(1),
  status: z.enum(MENTION_SOURCE_STATES),
  error: z.string().optional(),
});

export const FindingMentionsInputSchema = z.object({
  ref: z.string().min(1),
  limit: z.number().int().min(1).max(200).default(50),
});

export const FindingMentionsResultSchema = z.object({
  ref: z.string().regex(FINDING_IDENTIFIER_PATTERN),
  items: z.array(FindingMentionItemSchema),
  sources: z.array(FindingMentionSourceSchema),
});
export type FindingMentionsResult = z.infer<typeof FindingMentionsResultSchema>;
