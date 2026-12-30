import type { SQL } from "bun";
import {
  SCOUT_SNAPSHOT_ROW_LIMIT,
  type ScoutSnapshot,
} from "./scout-snapshot.ts";

const queryLimit = SCOUT_SNAPSHOT_ROW_LIMIT + 1;

type SourceRow = Record<string, unknown>;

function normalize(row: SourceRow): SourceRow {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [
      key,
      value instanceof Date
        ? value.toISOString()
        : Array.isArray(value)
          ? value.map((entry: unknown) =>
              entry instanceof Date ? entry.toISOString() : entry,
            )
          : value,
    ]),
  );
}

export async function readScoutHistory(
  db: SQL,
  environment: ScoutSnapshot["environment"],
) {
  return db.begin("ISOLATION LEVEL REPEATABLE READ READ ONLY", async (tx) => {
    await tx`SET LOCAL statement_timeout = '5s'`;
    await tx`SET LOCAL TIME ZONE 'UTC'`;
    const conversations = await tx<SourceRow[]>`
      SELECT "id", "discordId", "username", "status", "category", "muted",
        "userReadAt", "userReadMessageId", "lastMessageAt", "createdAt"
      FROM "SupportConversation" ORDER BY "id" LIMIT ${queryLimit}
    `;
    const messages = await tx<SourceRow[]>`
      SELECT "id", "conversationId", "discordId", "discordUsername",
        "authorDiscordId", "serverId", "rating", "body", "source", "direction",
        "context", "submissionId", "discordMessageId", "discordChannelId",
        "readAt", "createdAt", "deliveryStatus", "deliveryCompletedAt"
      FROM "Feedback" ORDER BY "id" LIMIT ${queryLimit}
    `;
    const attachments = await tx<SourceRow[]>`
      SELECT "id", "conversationId", "feedbackId", "name", "contentType",
        "size", "digest", "objectKey", "status", "createdAt"
      FROM "SupportAttachment" ORDER BY "id" LIMIT ${queryLimit}
    `;
    const jobs = await tx<SourceRow[]>`
      SELECT "id", "kind", "status", "conversationId", "attachmentId", "feedbackId",
        "objectKey", "errorCode", "attempts", "createdAt", "updatedAt"
      FROM "SupportJob" ORDER BY "id" LIMIT ${queryLimit}
    `;
    const throttles = await tx<SourceRow[]>`
      SELECT "discordId", "inboundAt", "uploadAt", "lastAlertAt",
        "lastReceiptAt", "lastFailureNoticeAt"
      FROM "SupportSenderThrottle" ORDER BY "discordId" LIMIT ${queryLimit}
    `;
    return {
      version: 1,
      environment,
      conversations: conversations.map((row) => ({
        ...normalize(row),
        visibility: "requester-and-operator",
      })),
      messages: messages.map((row) => ({
        ...normalize(row),
        visibility: "requester-and-operator",
      })),
      attachments: attachments.map((row) => ({
        ...normalize(row),
        visibility:
          row["feedbackId"] === null
            ? "unsubmitted-private"
            : "requester-and-operator",
      })),
      jobs: jobs.map((row) => ({
        ...normalize(row),
        visibility: "operator-only",
      })),
      throttles: throttles.map((row) => normalize(row)),
    };
  });
}
