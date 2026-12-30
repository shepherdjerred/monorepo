import { z } from "zod";
import { IdInputSchema } from "./contract.ts";

export const IssueMentionItemSchema = z.object({
  kind: z.enum(["tracker-issue", "forum-thread", "incident"]),
  identifier: z.string().min(1),
  title: z.string(),
  url: z.url(),
  status: z.string(),
  updatedAt: z.iso.datetime(),
  snippet: z.string().nullable(),
  reasons: z.array(z.enum(["relation", "link", "mention"])).min(1),
});
export type IssueMentionItem = z.infer<typeof IssueMentionItemSchema>;

export const MentionSourceStatusSchema = z.object({
  source: z.string().min(1),
  status: z.enum(["ok", "unavailable"]),
  error: z.string().optional(),
});
export type MentionSourceStatus = z.infer<typeof MentionSourceStatusSchema>;

export const IssueMentionsInputSchema = IdInputSchema.extend({
  limit: z.number().int().min(1).max(200).default(50),
});

export const IssueMentionsResponseSchema = z.object({
  ref: z.string().min(1),
  items: z.array(IssueMentionItemSchema),
  sources: z.array(MentionSourceStatusSchema),
});
export type IssueMentionsResponse = z.infer<typeof IssueMentionsResponseSchema>;
