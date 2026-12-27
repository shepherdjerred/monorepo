/**
 * Read-time backlinks ("Mentioned in") wire contract: computed at read time
 * across explicit links and current text using `ops-model/entity-refs` with no
 * new link tables. Timed-out or failing sources are reported explicitly as
 * `unavailable`.
 */
import { z } from "zod";

const BacklinkMatchReasonSchema = z.enum(["relation", "link", "mention"]);

const BacklinkEntityKindSchema = z.enum([
  "tracker-issue",
  "forum-thread",
  "incident",
]);

const BacklinkItemSchema = z.object({
  identifier: z.string().min(1),
  kind: BacklinkEntityKindSchema,
  title: z.string(),
  status: z.string(),
  url: z.url(),
  reasons: z.array(BacklinkMatchReasonSchema).min(1),
  snippet: z.string().nullable(),
  updatedAt: z.iso.datetime(),
});

const MentionSourceStatusSchema = z.enum(["ok", "unavailable"]);

const MentionSourceResultSchema = z.object({
  source: z.string().min(1),
  status: MentionSourceStatusSchema,
  error: z.string().optional(),
  items: z.array(BacklinkItemSchema),
});

export const BacklinksResultSchema = z.object({
  ref: z.string().min(1),
  kind: z.string().min(1),
  items: z.array(BacklinkItemSchema),
  sources: z.array(MentionSourceResultSchema),
});
export type BacklinksResult = z.infer<typeof BacklinksResultSchema>;

export const MentionsInputSchema = z
  .object({
    ref: z.string().trim().min(1).max(200),
    limit: z.number().int().min(1).max(200).default(50),
    localOnly: z.boolean().optional(),
  })
  .strict();
