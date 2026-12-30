/**
 * Cursor-paginated listing and event-history procedure schemas.
 */
import { z } from "zod";
import {
  ActorRefSchema,
  BoardSlugSchema,
  ThreadStateSchema,
} from "./contract.ts";
import {
  ArtifactSummarySchema,
  BoardSummarySchema,
  ThreadViewSchema,
} from "./procedures.ts";

const Timestamp = z.iso.datetime();
const Id = z.uuid();
const CursorToken = z.string().min(1).max(256);

export const BoardListPageInputSchema = z
  .strictObject({
    state: z.enum(["active", "archived", "kept", "all"]).default("all"),
    limit: z.number().int().min(1).max(200).default(50),
    cursor: CursorToken.optional(),
  })
  .default({ state: "all", limit: 50 });

export const BoardListPageOutputSchema = z.strictObject({
  items: z.array(BoardSummarySchema),
  nextCursor: z.string().nullable(),
});

export const ArtifactListPageInputSchema = z
  .strictObject({
    board: BoardSlugSchema.optional(),
    ownerKey: z.string().min(1).optional(),
    limit: z.number().int().min(1).max(200).default(50),
    cursor: CursorToken.optional(),
  })
  .default({ limit: 50 });

export const ArtifactListPageOutputSchema = z.strictObject({
  items: z.array(ArtifactSummarySchema),
  nextCursor: z.string().nullable(),
});

export const ThreadListPageInputSchema = z
  .strictObject({
    board: BoardSlugSchema.optional(),
    artifactId: Id.optional(),
    state: ThreadStateSchema.optional(),
    limit: z.number().int().min(1).max(200).default(50),
    cursor: CursorToken.optional(),
  })
  .default({ limit: 50 });

export const ThreadListPageOutputSchema = z.strictObject({
  items: z.array(ThreadViewSchema),
  nextCursor: z.string().nullable(),
});

/** `events.list`: cursor-paginated change history, newest first. */
export const EventListInputSchema = z
  .strictObject({
    board: BoardSlugSchema.optional(),
    kind: z.string().min(1).max(100).optional(),
    limit: z.number().int().min(1).max(200).default(50),
    cursor: CursorToken.optional(),
  })
  .default({ limit: 50 });

export const EventViewSchema = z.strictObject({
  seq: z.number().int().positive(),
  boardId: Id.nullable(),
  kind: z.string(),
  entityId: z.string(),
  actor: ActorRefSchema,
  requestId: z.string(),
  occurredAt: Timestamp,
});
export type EventView = z.infer<typeof EventViewSchema>;

export const EventListOutputSchema = z.strictObject({
  items: z.array(EventViewSchema),
  nextCursor: z.string().nullable(),
});

// ── Read-time backlinks ("Mentioned in") ────────────────────────────────────

export const BoardMentionsInputSchema = z.strictObject({
  slug: BoardSlugSchema,
  limit: z.number().int().min(1).max(100).default(50),
});

const ArtifactBacklinkReasonSchema = z.enum(["relation", "link", "mention"]);

const ArtifactBacklinkKindSchema = z.enum([
  "tracker-issue",
  "forum-thread",
  "incident",
]);

const ArtifactBacklinkItemSchema = z.strictObject({
  identifier: z.string().min(1),
  kind: ArtifactBacklinkKindSchema,
  title: z.string(),
  status: z.string(),
  url: z.string().min(1),
  reasons: z.array(ArtifactBacklinkReasonSchema).min(1),
  snippet: z.string().nullable(),
  updatedAt: Timestamp,
});

const ArtifactMentionSourceSchema = z.strictObject({
  source: z.string().min(1),
  status: z.enum(["ok", "unavailable"]),
  error: z.string().optional(),
  items: z.array(ArtifactBacklinkItemSchema),
});

export const BoardMentionsResultSchema = z.strictObject({
  slug: BoardSlugSchema,
  refs: z.array(z.string().min(1)),
  items: z.array(ArtifactBacklinkItemSchema),
  sources: z.array(ArtifactMentionSourceSchema),
});

export const UpstreamBacklinksPayloadSchema = z.strictObject({
  ref: z.string().min(1),
  kind: z.string().min(1),
  items: z.array(ArtifactBacklinkItemSchema),
  sources: z.array(ArtifactMentionSourceSchema),
});

export type ArtifactBacklinkItem = z.infer<typeof ArtifactBacklinkItemSchema>;
export type ArtifactMentionSource = z.infer<typeof ArtifactMentionSourceSchema>;
export type BoardMentionsResult = z.infer<typeof BoardMentionsResultSchema>;
