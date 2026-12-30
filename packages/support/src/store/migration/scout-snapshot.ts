import { canonicalJson } from "@shepherdjerred/ops-model/encoding/canonical-json.ts";
import { z } from "zod";

export const SCOUT_SNAPSHOT_ROW_LIMIT = 1000;
const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024;
const TimestampSchema = z.iso.datetime({ precision: 3 });
const OptionalTimestampSchema = TimestampSchema.nullable();
const RowIdSchema = z.string().min(1).max(512);
const ObjectKeySchema = RowIdSchema.regex(/^[^/:?#\s]+\/[^/:?#\s]+$/);
const MessageIdSchema = z.int().positive();
const DiscordIdSchema = z.string().regex(/^\d{17,20}$/);
const RequesterVisibilitySchema = z.literal("requester-and-operator");

const ConversationSchema = z.strictObject({
  id: RowIdSchema,
  discordId: DiscordIdSchema,
  username: z.string().max(512).nullable(),
  status: z.enum(["OPEN", "WAITING_ON_USER", "RESOLVED"]),
  category: z.enum(["HELP", "BUG", "IDEA"]).nullable(),
  muted: z.boolean(),
  userReadAt: OptionalTimestampSchema,
  userReadMessageId: z.int().nonnegative(),
  lastMessageAt: TimestampSchema,
  createdAt: TimestampSchema,
  visibility: RequesterVisibilitySchema,
});

const ContextSchema = z.strictObject({
  page: z
    .string()
    .max(300)
    .regex(/^\/app\/[\w./%-]*$/)
    .optional(),
  matchId: z.string().max(100).optional(),
  serverId: DiscordIdSchema.optional(),
  revision: z.string().max(100).optional(),
});

const MessageSchema = z.strictObject({
  id: MessageIdSchema,
  conversationId: RowIdSchema,
  discordId: DiscordIdSchema,
  discordUsername: z.string().max(512).nullable(),
  authorDiscordId: DiscordIdSchema.nullable(),
  serverId: DiscordIdSchema.nullable(),
  rating: z.int().nullable(),
  body: z.string().max(65_536),
  source: z.enum(["WEB", "DISCORD_DM", "DISCORD_MODAL"]),
  direction: z.enum(["INBOUND", "OUTBOUND"]),
  context: ContextSchema,
  submissionId: RowIdSchema.nullable(),
  discordMessageId: DiscordIdSchema.nullable(),
  discordChannelId: DiscordIdSchema.nullable(),
  readAt: OptionalTimestampSchema,
  createdAt: TimestampSchema,
  deliveryStatus: z.enum(["SENT", "FAILED", "DM_DISABLED"]).nullable(),
  deliveryCompletedAt: OptionalTimestampSchema,
  visibility: RequesterVisibilitySchema,
});

const AttachmentSchema = z.strictObject({
  id: RowIdSchema,
  conversationId: RowIdSchema,
  feedbackId: MessageIdSchema.nullable(),
  name: z.string().max(512),
  contentType: z.string().max(512),
  size: z.int().nonnegative(),
  digest: z.string().max(512).nullable(),
  objectKey: ObjectKeySchema,
  status: z.enum(["STORED", "FAILED"]),
  createdAt: TimestampSchema,
  visibility: z.enum(["requester-and-operator", "unsubmitted-private"]),
});

const JobSchema = z.strictObject({
  id: RowIdSchema,
  kind: z.enum([
    "ALERT",
    "ACKNOWLEDGEMENT",
    "REPLY",
    "ARCHIVE",
    "DELETE_OBJECT",
  ]),
  status: z.enum(["SENT", "FAILED", "BLOCKED", "SKIPPED"]),
  conversationId: RowIdSchema.nullable(),
  attachmentId: RowIdSchema.nullable(),
  feedbackId: MessageIdSchema.nullable(),
  objectKey: ObjectKeySchema.nullable(),
  errorCode: z.string().max(512).nullable(),
  attempts: z.int().nonnegative(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
  visibility: z.literal("operator-only"),
});

const ThrottleSchema = z.strictObject({
  discordId: DiscordIdSchema,
  inboundAt: z.array(TimestampSchema).max(SCOUT_SNAPSHOT_ROW_LIMIT),
  uploadAt: z.array(TimestampSchema).max(SCOUT_SNAPSHOT_ROW_LIMIT),
  lastAlertAt: OptionalTimestampSchema,
  lastReceiptAt: OptionalTimestampSchema,
  lastFailureNoticeAt: OptionalTimestampSchema,
});

const ScoutSnapshotSchema = z.strictObject({
  version: z.literal(1),
  environment: z.enum(["beta", "prod"]),
  conversations: z.array(ConversationSchema).max(SCOUT_SNAPSHOT_ROW_LIMIT),
  messages: z.array(MessageSchema).max(SCOUT_SNAPSHOT_ROW_LIMIT),
  attachments: z.array(AttachmentSchema).max(SCOUT_SNAPSHOT_ROW_LIMIT),
  jobs: z.array(JobSchema).max(SCOUT_SNAPSHOT_ROW_LIMIT),
  throttles: z.array(ThrottleSchema).max(SCOUT_SNAPSHOT_ROW_LIMIT),
});

export type ScoutSnapshot = z.infer<typeof ScoutSnapshotSchema>;

function indexed<Key, Row>(rows: readonly Row[], key: (row: Row) => Key) {
  const index = new Map(rows.map((row) => [key(row), row]));
  if (index.size !== rows.length)
    throw new Error("Scout snapshot has duplicate row keys");
  return index;
}

function compareId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validateOwnership(snapshot: ScoutSnapshot) {
  const conversations = indexed(snapshot.conversations, (row) => row.id);
  const messages = indexed(snapshot.messages, (row) => row.id);
  indexed(snapshot.conversations, (row) => row.discordId);
  indexed(snapshot.attachments, (row) => row.id);
  indexed(snapshot.attachments, (row) => row.objectKey);
  indexed(snapshot.jobs, (row) => row.id);
  indexed(snapshot.throttles, (row) => row.discordId);
  for (const message of snapshot.messages) {
    if (
      conversations.get(message.conversationId)?.discordId !== message.discordId
    )
      throw new Error(
        "Scout snapshot has a message outside its requester conversation",
      );
  }
  for (const attachment of snapshot.attachments) {
    const message =
      attachment.feedbackId === null
        ? undefined
        : messages.get(attachment.feedbackId);
    const unsubmitted = attachment.feedbackId === null;
    if (
      !conversations.has(attachment.conversationId) ||
      (!unsubmitted && message?.conversationId !== attachment.conversationId) ||
      (attachment.visibility === "unsubmitted-private") !== unsubmitted
    ) {
      throw new Error(
        "Scout snapshot has an invalid attachment owner or visibility",
      );
    }
  }
  if (
    snapshot.jobs.some(
      (row) => row.kind === "DELETE_OBJECT" && row.status !== "SENT",
    )
  )
    throw new Error("Scout snapshot has an unfinished attachment deletion");
}

/** Validate and canonicalize an in-memory export without surfacing row contents. */
export function parseScoutSnapshot(input: unknown): ScoutSnapshot {
  const result = ScoutSnapshotSchema.safeParse(input);
  if (!result.success)
    throw new Error(
      "Scout snapshot has unsupported, unfinished, or unassigned rows",
    );
  const snapshot = result.data;
  validateOwnership(snapshot);
  const normalized = {
    ...snapshot,
    conversations: snapshot.conversations.toSorted((a, b) =>
      compareId(a.id, b.id),
    ),
    messages: snapshot.messages.toSorted((a, b) => a.id - b.id),
    attachments: snapshot.attachments.toSorted((a, b) => compareId(a.id, b.id)),
    jobs: snapshot.jobs.toSorted((a, b) => compareId(a.id, b.id)),
    throttles: snapshot.throttles.toSorted((a, b) =>
      compareId(a.discordId, b.discordId),
    ),
  };
  if (Buffer.byteLength(canonicalJson(normalized)) > MAX_SNAPSHOT_BYTES)
    throw new Error("Scout snapshot exceeds its byte limit");
  return normalized;
}
