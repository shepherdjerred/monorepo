import { DiscordAccountIdSchema } from "@scout-for-lol/data";
import type { Prisma } from "#generated/prisma/client/index.js";
import type { Db } from "#src/database/index.ts";
import { z } from "zod";

const PageSizeSchema = z.number().int().min(1).max(500);
const DEFAULT_PAGE_SIZE = 100;

const conversationSelect = {
  id: true,
  discordId: true,
  status: true,
  category: true,
  muted: true,
  userReadAt: true,
  userReadMessageId: true,
  lastMessageAt: true,
  createdAt: true,
  _count: { select: { messages: true, attachments: true } },
} as const satisfies Prisma.SupportConversationSelect;

const messageSelect = {
  id: true,
  conversationId: true,
  discordId: true,
  authorDiscordId: true,
  source: true,
  direction: true,
  submissionId: true,
  discordMessageId: true,
  discordChannelId: true,
  readAt: true,
  createdAt: true,
  deliveryStatus: true,
  deliveryCompletedAt: true,
} as const satisfies Prisma.FeedbackSelect;

const attachmentSelect = {
  id: true,
  conversationId: true,
  feedbackId: true,
  status: true,
  size: true,
  contentType: true,
  createdAt: true,
} as const satisfies Prisma.SupportAttachmentSelect;

const jobSelect = {
  id: true,
  kind: true,
  status: true,
  conversationId: true,
  attachmentId: true,
  feedbackId: true,
  attempts: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.SupportJobSelect;

const throttleSelect = {
  discordId: true,
  inboundAt: true,
  uploadAt: true,
  lastAlertAt: true,
  lastReceiptAt: true,
  lastFailureNoticeAt: true,
} as const satisfies Prisma.SupportSenderThrottleSelect;

type ConversationRow = Prisma.SupportConversationGetPayload<{
  select: typeof conversationSelect;
}>;

type LegacyConversation = Omit<ConversationRow, "_count"> & {
  readonly visibility: "requester-and-operator";
  readonly muteOnly: boolean;
};
type MessageRow = Prisma.FeedbackGetPayload<{
  select: typeof messageSelect;
}>;
type LegacyMessage = MessageRow & {
  readonly visibility: "requester-and-operator";
};
type AttachmentRow = Prisma.SupportAttachmentGetPayload<{
  select: typeof attachmentSelect;
}>;
type LegacyAttachment = AttachmentRow & {
  readonly visibility: "requester-and-operator" | "unsubmitted-private";
};
type JobRow = Prisma.SupportJobGetPayload<{ select: typeof jobSelect }>;
type LegacyJob = JobRow & {
  readonly visibility: "operator-only";
  readonly deletionMarker: boolean;
};
type LegacyThrottle = Prisma.SupportSenderThrottleGetPayload<{
  select: typeof throttleSelect;
}>;

type Cursor = number | string;
type PageInput<Key extends Cursor> = {
  readonly after: Key | null;
  readonly pageSize?: number;
};
type Page<Row, Key extends Cursor> = {
  readonly records: readonly Row[];
  readonly nextCursor: Key | null;
};

export type LegacySupportReader = {
  readonly conversations: (
    input: PageInput<string>,
  ) => Promise<Page<LegacyConversation, string>>;
  readonly messages: (
    input: PageInput<number>,
  ) => Promise<Page<LegacyMessage, number>>;
  readonly attachments: (
    input: PageInput<string>,
  ) => Promise<Page<LegacyAttachment, string>>;
  readonly jobs: (input: PageInput<string>) => Promise<Page<LegacyJob, string>>;
  readonly throttles: (
    input: PageInput<string>,
  ) => Promise<Page<LegacyThrottle, string>>;
};

type LegacySupportDb = Pick<
  Db,
  | "supportConversation"
  | "feedback"
  | "supportAttachment"
  | "supportJob"
  | "supportSenderThrottle"
>;

async function readPage<Row, Record, Key extends Cursor>(
  input: PageInput<Key>,
  key: (row: Row) => Key,
  project: (row: Row) => Record,
  read: (take: number) => Promise<Row[]>,
): Promise<Page<Record, Key>> {
  const limit = PageSizeSchema.parse(input.pageSize ?? DEFAULT_PAGE_SIZE);
  const rows = await read(limit + 1);
  const visible = rows.slice(0, limit);
  const tail = visible.at(-1);
  return {
    records: visible.map((row) => project(row)),
    nextCursor: tail !== undefined && rows.length > limit ? key(tail) : null,
  };
}

function conversationRecord({
  _count,
  ...row
}: ConversationRow): LegacyConversation {
  return {
    ...row,
    visibility: "requester-and-operator",
    // Erasure preserves the restriction when the requester was muted. The
    // shape also occurs for an empty muted conversation. It proves that no
    // history should be imported from the row, not that a deletion occurred.
    muteOnly: row.muted && _count.messages === 0 && _count.attachments === 0,
  };
}

/**
 * Read-only, in-process metadata projection. The caller supplies an
 * environment-specific Prisma client or transaction. Page by the table's
 * primary key so a removed cursor row cannot make the next page disappear.
 *
 * For a cutover use one consistent snapshot and replay late changes. The
 * legacy schema hard-deletes history and does not record every erasure.
 */
export function createLegacySupportReader(
  db: LegacySupportDb,
): LegacySupportReader {
  return {
    conversations: (input) =>
      readPage(
        input,
        (row) => row.id,
        conversationRecord,
        async (take) =>
          db.supportConversation.findMany({
            ...(input.after === null
              ? {}
              : { where: { id: { gt: input.after } } }),
            orderBy: { id: "asc" },
            take,
            select: conversationSelect,
          }),
      ),
    messages: (input) =>
      readPage(
        input,
        (row) => row.id,
        (row: MessageRow) => ({ ...row, visibility: "requester-and-operator" }),
        async (take) =>
          db.feedback.findMany({
            ...(input.after === null
              ? {}
              : { where: { id: { gt: input.after } } }),
            orderBy: { id: "asc" },
            take,
            select: messageSelect,
          }),
      ),
    attachments: (input) =>
      readPage(
        input,
        (row) => row.id,
        (row: AttachmentRow) => ({
          ...row,
          visibility:
            row.feedbackId === null
              ? "unsubmitted-private"
              : "requester-and-operator",
        }),
        async (take) =>
          db.supportAttachment.findMany({
            ...(input.after === null
              ? {}
              : { where: { id: { gt: input.after } } }),
            orderBy: { id: "asc" },
            take,
            select: attachmentSelect,
          }),
      ),
    jobs: (input) =>
      readPage(
        input,
        (row) => row.id,
        (row: JobRow) => ({
          ...row,
          visibility: "operator-only",
          deletionMarker: row.kind === "DELETE_OBJECT",
        }),
        async (take) =>
          db.supportJob.findMany({
            ...(input.after === null
              ? {}
              : { where: { id: { gt: input.after } } }),
            orderBy: { id: "asc" },
            take,
            select: jobSelect,
          }),
      ),
    throttles: (input) =>
      readPage(
        input,
        (row) => row.discordId,
        (row: LegacyThrottle) => row,
        async (take) =>
          db.supportSenderThrottle.findMany({
            ...(input.after === null
              ? {}
              : {
                  where: {
                    discordId: {
                      gt: DiscordAccountIdSchema.parse(input.after),
                    },
                  },
                }),
            orderBy: { discordId: "asc" },
            take,
            select: throttleSelect,
          }),
      ),
  };
}

async function scan<Row, Key extends Cursor>(
  read: (input: PageInput<Key>) => Promise<Page<Row, Key>>,
  accumulate: (row: Row) => void,
  pageSize?: number,
): Promise<void> {
  let after: Key | null = null;
  for (;;) {
    const page: Page<Row, Key> = await read({
      after,
      ...(pageSize === undefined ? {} : { pageSize }),
    });
    for (const row of page.records) accumulate(row);
    if (page.nextCursor === null) return;
    if (page.nextCursor === after || page.records.length === 0) {
      throw new Error("Legacy Support migration page did not advance.");
    }
    after = page.nextCursor;
  }
}

export type LegacySupportMigrationReport = {
  readonly conversations: { total: number; muted: number; muteOnly: number };
  readonly messages: {
    inbound: number;
    outbound: number;
    unassigned: number;
    read: number;
  };
  readonly attachments: {
    attached: number;
    unsubmitted: number;
    stored: number;
    bytes: number;
  };
  readonly jobs: {
    total: number;
    queued: number;
    sending: number;
    unknown: number;
    detached: number;
    deletionMarkers: number;
    pendingDeletion: number;
  };
  readonly senderThrottles: number;
};

/** Collect counts only. No customer, message, file, or cursor identifiers. */
export async function reportLegacySupportMigration(
  reader: LegacySupportReader,
  pageSize?: number,
): Promise<LegacySupportMigrationReport> {
  const conversations = { total: 0, muted: 0, muteOnly: 0 };
  const messages = { inbound: 0, outbound: 0, unassigned: 0, read: 0 };
  const attachments = { attached: 0, unsubmitted: 0, stored: 0, bytes: 0 };
  const jobs = {
    total: 0,
    queued: 0,
    sending: 0,
    unknown: 0,
    detached: 0,
    deletionMarkers: 0,
    pendingDeletion: 0,
  };
  let senderThrottles = 0;

  await scan(
    reader.conversations,
    (row) => {
      conversations.total += 1;
      if (row.muted) conversations.muted += 1;
      if (row.muteOnly) conversations.muteOnly += 1;
    },
    pageSize,
  );
  await scan(
    reader.messages,
    (row) => {
      if (row.direction === "INBOUND") messages.inbound += 1;
      else messages.outbound += 1;
      if (row.conversationId === null) messages.unassigned += 1;
      if (row.readAt !== null) messages.read += 1;
    },
    pageSize,
  );
  await scan(
    reader.attachments,
    (row) => {
      if (row.feedbackId === null) attachments.unsubmitted += 1;
      else attachments.attached += 1;
      if (row.status === "STORED") attachments.stored += 1;
      attachments.bytes += row.size;
    },
    pageSize,
  );
  await scan(
    reader.jobs,
    (row) => {
      jobs.total += 1;
      if (row.status === "QUEUED") jobs.queued += 1;
      if (row.status === "SENDING") jobs.sending += 1;
      if (row.status === "UNKNOWN") jobs.unknown += 1;
      if (row.conversationId === null) jobs.detached += 1;
      if (row.deletionMarker) {
        jobs.deletionMarkers += 1;
        if (row.status !== "SENT") jobs.pendingDeletion += 1;
      }
    },
    pageSize,
  );
  await scan(
    reader.throttles,
    () => {
      senderThrottles += 1;
    },
    pageSize,
  );

  return { conversations, messages, attachments, jobs, senderThrottles };
}
