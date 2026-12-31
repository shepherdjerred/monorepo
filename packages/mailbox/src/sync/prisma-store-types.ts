import {
  Prisma,
  type FolderWatchMode as PrismaFolderWatchMode,
  type MailboxAccount as PrismaMailboxAccount,
  type MailboxActionLog as PrismaMailboxActionLog,
  type MailboxEvent as PrismaMailboxEvent,
  type MailboxEventKind as PrismaMailboxEventKind,
  type MailboxFolder as PrismaMailboxFolder,
  type MailboxMessage as PrismaMailboxMessage,
} from "#generated/prisma/client.ts";
import type {
  EmailEnvelopeFields,
  NormalizedEmailMessage,
} from "@shepherdjerred/mailbox/transport/types.ts";
import { z } from "zod";
import type {
  MailboxAccountRecord,
  MailboxActionLogRecord,
  MailboxEventKind,
  MailboxEventRecord,
  MailboxFolderRecord,
  MailboxMessageRecord,
  UndoMoveAction,
} from "./store-types.ts";

const ToAddressesSchema = z.array(z.string());
const SpamHeadersSchema = z.record(z.string(), z.array(z.string()));
const UndoMoveActionSchema = z.object({
  type: z.literal("move"),
  accountId: z.string(),
  messageId: z.string(),
  targetFolder: z.string(),
});
const UniqueErrorCodeSchema = z.object({
  code: z.literal("P2002"),
});

export type MailboxMessageWithFolder = Omit<PrismaMailboxMessage, "rawBody"> & {
  /** Absent when the query leaves it out. */
  readonly rawBody?: string | null;
  readonly folder: { readonly folderPath: string };
};

export type MailboxPrismaTx = {
  readonly mailboxAccount: {
    readonly findMany: (args?: {
      readonly orderBy?: { readonly createdAt: "asc" | "desc" };
    }) => Promise<PrismaMailboxAccount[]>;
    readonly findUnique: (args: {
      readonly where: { readonly id: string };
    }) => Promise<PrismaMailboxAccount | null>;
  };
  readonly mailboxFolder: {
    readonly findMany: (args?: {
      readonly where?: { readonly accountId?: string };
      readonly orderBy?: { readonly folderPath: "asc" | "desc" };
    }) => Promise<PrismaMailboxFolder[]>;
    readonly upsert: (args: {
      readonly where: {
        readonly accountId_folderPath: {
          readonly accountId: string;
          readonly folderPath: string;
        };
      };
      readonly update: Record<string, never>;
      readonly create: {
        readonly accountId: string;
        readonly folderPath: string;
        readonly watchMode: PrismaFolderWatchMode;
      };
    }) => Promise<PrismaMailboxFolder>;
    readonly update: (args: {
      readonly where: { readonly id: string };
      readonly data: {
        readonly uidValidity: bigint | null;
        readonly highestModSeq: bigint | null;
        readonly lastSeenUid: number;
        readonly deltaLink?: string | null;
      };
    }) => Promise<PrismaMailboxFolder>;
  };
  readonly mailboxMessage: {
    readonly findUnique: (args: {
      readonly where:
        | { readonly id: string }
        | {
            readonly accountId_stableKey: {
              readonly accountId: string;
              readonly stableKey: string;
            };
          };
      readonly include: {
        readonly folder: { readonly select: { readonly folderPath: true } };
      };
    }) => Promise<MailboxMessageWithFolder | null>;
    readonly findMany: (args: {
      readonly where: {
        readonly accountId?: string;
        readonly folder?: { readonly folderPath: string };
      };
      readonly include: {
        readonly folder: { readonly select: { readonly folderPath: true } };
      };
      readonly omit: { readonly rawBody: true };
      readonly orderBy: { readonly eventSeq: "desc" | "asc" };
      readonly take?: number;
    }) => Promise<MailboxMessageWithFolder[]>;
    readonly create: (args: {
      readonly data: EmailEnvelopeFields & {
        readonly accountId: string;
        readonly stableKey: string;
        readonly folderId: string;
        readonly currentUid: number;
        readonly providerMessageId?: string | null;
        readonly s3RawKey: string;
        readonly rawBody: string | null;
        readonly toAddresses: Prisma.InputJsonValue;
        readonly xSpamHeadersJson: Prisma.InputJsonValue;
        readonly eventSeq: bigint;
      };
      readonly include: {
        readonly folder: { readonly select: { readonly folderPath: true } };
      };
    }) => Promise<MailboxMessageWithFolder>;
    readonly update: (args: {
      readonly where: { readonly id: string };
      readonly data: {
        readonly folderId?: string;
        readonly currentUid?: number;
        readonly providerMessageId?: string | null;
        readonly eventSeq?: bigint;
      };
      readonly include: {
        readonly folder: { readonly select: { readonly folderPath: true } };
      };
    }) => Promise<MailboxMessageWithFolder>;
  };
  readonly mailboxEvent: {
    readonly create: (args: {
      readonly data: {
        readonly kind: PrismaMailboxEventKind;
        readonly accountId: string;
        readonly messageId: string;
        readonly fromFolderPath: string | null;
        readonly toFolderPath: string;
      };
    }) => Promise<PrismaMailboxEvent>;
    readonly findMany: (args: {
      readonly where: { readonly eventSeq: { readonly gt: bigint } };
      readonly orderBy: { readonly eventSeq: "asc" };
      readonly take: number;
    }) => Promise<PrismaMailboxEvent[]>;
  };
  readonly mailboxActionLog: {
    readonly findUnique: (args: {
      readonly where: { readonly idempotencyKey: string };
    }) => Promise<PrismaMailboxActionLog | null>;
    readonly create: (args: {
      readonly data: {
        readonly idempotencyKey: string;
        readonly accountId: string;
        readonly messageId: string;
        readonly previousFolder: string;
        readonly targetFolder: string;
        readonly reason: string;
        readonly undoAction: Prisma.InputJsonValue;
        readonly actorConsumerId: string;
      };
    }) => Promise<PrismaMailboxActionLog>;
    readonly findMany: (args: {
      readonly where?: { readonly accountId?: string };
      readonly orderBy: { readonly appliedAt: "desc" };
      readonly take?: number;
    }) => Promise<PrismaMailboxActionLog[]>;
  };
};

export type MailboxPrismaClient = MailboxPrismaTx & {
  readonly $transaction: <T>(
    fn: (tx: MailboxPrismaTx) => Promise<T>,
  ) => Promise<T>;
  readonly $disconnect: () => Promise<void>;
};

export type UpsertMailboxMessageParams = {
  readonly accountId: string;
  readonly folderId: string;
  readonly folderPath: string;
  readonly currentUid: number;
  readonly providerMessageId?: string | null | undefined;
  readonly s3RawKey: string;
  readonly rawBody: string | null;
  readonly parsed: NormalizedEmailMessage;
};

export type UpsertMailboxMessageResult =
  | {
      readonly outcome: "arrived" | "moved";
      readonly message: MailboxMessageRecord;
      readonly event: MailboxEventRecord;
    }
  | {
      readonly outcome: "unchanged";
      readonly message: MailboxMessageRecord;
      readonly event: undefined;
    };

function mapEventKindFromPrisma(
  kind: PrismaMailboxEventKind,
): MailboxEventKind {
  return kind === "message_arrived" ? "message.arrived" : "message.moved";
}

export function mapAccount(row: PrismaMailboxAccount): MailboxAccountRecord {
  return {
    id: row.id,
    provider: row.provider,
    emailAddress: row.emailAddress,
    imapHost: row.imapHost,
    imapPort: row.imapPort,
    authMode: row.authMode,
    transportKey: row.transportKey,
    status: row.status,
    lastError: row.lastError,
  };
}

export function mapFolder(row: PrismaMailboxFolder): MailboxFolderRecord {
  return {
    id: row.id,
    accountId: row.accountId,
    folderPath: row.folderPath,
    watchMode: row.watchMode,
    uidValidity: row.uidValidity,
    highestModSeq: row.highestModSeq,
    lastSeenUid: row.lastSeenUid,
    deltaLink: row.deltaLink,
  };
}

export function mapMessage(
  row: MailboxMessageWithFolder,
): MailboxMessageRecord {
  const toAddresses = ToAddressesSchema.safeParse(row.toAddresses);
  const spamHeaders = SpamHeadersSchema.safeParse(row.xSpamHeadersJson);
  return {
    id: row.id,
    accountId: row.accountId,
    stableKey: row.stableKey,
    folderId: row.folderId,
    folderPath: row.folder.folderPath,
    currentUid: row.currentUid,
    providerMessageId: row.providerMessageId,
    s3RawKey: row.s3RawKey,
    subject: row.subject,
    fromAddress: row.fromAddress,
    toAddresses: toAddresses.success ? toAddresses.data : [],
    receivedAt: row.receivedAt,
    excerptText: row.excerptText,
    replyTo: row.replyTo,
    returnPath: row.returnPath,
    deliveredTo: row.deliveredTo,
    inReplyTo: row.inReplyTo,
    referencesHeader: row.referencesHeader,
    authenticationResults: row.authenticationResults,
    listUnsubscribe: row.listUnsubscribe,
    listId: row.listId,
    xSpamHeadersJson: spamHeaders.success ? spamHeaders.data : {},
    contentSha256: row.contentSha256,
    eventSeq: row.eventSeq,
  };
}

export function mapEvent(row: PrismaMailboxEvent): MailboxEventRecord {
  return {
    eventSeq: row.eventSeq,
    kind: mapEventKindFromPrisma(row.kind),
    accountId: row.accountId,
    messageId: row.messageId,
    fromFolderPath: row.fromFolderPath,
    toFolderPath: row.toFolderPath,
    createdAt: row.createdAt,
  };
}

export function mapActionLog(
  row: PrismaMailboxActionLog,
): MailboxActionLogRecord {
  const undoAction: UndoMoveAction = UndoMoveActionSchema.parse(row.undoAction);
  return {
    id: row.id,
    idempotencyKey: row.idempotencyKey,
    accountId: row.accountId,
    messageId: row.messageId,
    previousFolder: row.previousFolder,
    targetFolder: row.targetFolder,
    reason: row.reason,
    undoAction,
    actorConsumerId: row.actorConsumerId,
    appliedAt: row.appliedAt,
  };
}

export function serializeSpamHeaders(
  headers: Readonly<Record<string, readonly string[]>>,
): Prisma.InputJsonValue {
  const result: Record<string, string[]> = {};
  for (const [key, values] of Object.entries(headers)) {
    result[key] = [...values];
  }
  return result;
}

export function isUniqueConstraintError(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    return error.code === "P2002";
  }
  return UniqueErrorCodeSchema.safeParse(error).success;
}
