import { PrismaClient } from "#generated/prisma/client.ts";
import { createDatabaseAdapter } from "@shepherdjerred/mailbox/db.ts";
import type {
  FolderSyncCursor,
  FolderWatchMode,
} from "@shepherdjerred/mailbox/transport/types.ts";
import {
  createMessageWithArrivedEvent,
  FOLDER_INCLUDE,
  moveExistingMessageInTx,
} from "./prisma-store-tx.ts";
import {
  isUniqueConstraintError,
  mapAccount,
  mapActionLog,
  mapEvent,
  mapFolder,
  mapMessage,
  type MailboxPrismaClient,
  type UpsertMailboxMessageParams,
  type UpsertMailboxMessageResult,
} from "./prisma-store-types.ts";
import type {
  MailboxAccountRecord,
  MailboxActionLogRecord,
  MailboxEventRecord,
  MailboxFolderRecord,
  MailboxMessageDetail,
  MailboxMessageRecord,
  MailboxStore,
} from "./store-types.ts";

/** Creates a PrismaClient backed by `@prisma/adapter-pg` for the mailbox database. */
export function createMailboxPrismaClient(
  connectionString: string,
): PrismaClient {
  return new PrismaClient({
    adapter: createDatabaseAdapter(connectionString),
  });
}

/**
 * PostgreSQL-backed `MailboxStore` implemented with Prisma 7.
 *
 * All message arrivals and cross-folder moves run inside atomic database
 * transactions so `MailboxMessage.eventSeq` stays strictly aligned with the
 * monotonic `MailboxEvent.eventSeq` sequence.
 */
export class PrismaMailboxStore implements MailboxStore {
  private readonly prisma: MailboxPrismaClient;

  constructor(prisma: MailboxPrismaClient) {
    this.prisma = prisma;
  }

  async disconnect(): Promise<void> {
    await this.prisma.$disconnect();
  }

  async listAccounts(): Promise<readonly MailboxAccountRecord[]> {
    const rows = await this.prisma.mailboxAccount.findMany({
      orderBy: { createdAt: "asc" },
    });
    return rows.map((row) => mapAccount(row));
  }

  async getAccount(
    accountId: string,
  ): Promise<MailboxAccountRecord | undefined> {
    const row = await this.prisma.mailboxAccount.findUnique({
      where: { id: accountId },
    });
    return row === null ? undefined : mapAccount(row);
  }

  async listFolders(
    accountId?: string,
  ): Promise<readonly MailboxFolderRecord[]> {
    const rows = await this.prisma.mailboxFolder.findMany({
      ...(accountId === undefined ? {} : { where: { accountId } }),
      orderBy: { folderPath: "asc" },
    });
    return rows.map((row) => mapFolder(row));
  }

  async getOrCreateFolder(
    accountId: string,
    folderPath: string,
    watchMode: FolderWatchMode = "idle",
  ): Promise<MailboxFolderRecord> {
    const row = await this.prisma.mailboxFolder.upsert({
      where: { accountId_folderPath: { accountId, folderPath } },
      update: {},
      create: { accountId, folderPath, watchMode },
    });
    return mapFolder(row);
  }

  async updateFolderCursor(
    folderId: string,
    cursor: FolderSyncCursor,
  ): Promise<MailboxFolderRecord> {
    const row = await this.prisma.mailboxFolder.update({
      where: { id: folderId },
      data: {
        uidValidity: cursor.uidValidity,
        highestModSeq: cursor.highestModSeq,
        lastSeenUid: cursor.lastSeenUid,
        ...(cursor.deltaLink === undefined
          ? {}
          : { deltaLink: cursor.deltaLink }),
      },
    });
    return mapFolder(row);
  }

  async findMessageByStableKey(
    accountId: string,
    stableKey: string,
  ): Promise<MailboxMessageRecord | undefined> {
    const row = await this.prisma.mailboxMessage.findUnique({
      where: { accountId_stableKey: { accountId, stableKey } },
      include: FOLDER_INCLUDE,
    });
    return row === null ? undefined : mapMessage(row);
  }

  async getMessage(
    messageId: string,
  ): Promise<MailboxMessageDetail | undefined> {
    const row = await this.prisma.mailboxMessage.findUnique({
      where: { id: messageId },
      include: FOLDER_INCLUDE,
    });
    return row === null
      ? undefined
      : { ...mapMessage(row), rawBody: row.rawBody ?? null };
  }

  async listMessages(params: {
    readonly accountId?: string | undefined;
    readonly folderPath?: string | undefined;
    readonly limit?: number | undefined;
  }): Promise<readonly MailboxMessageRecord[]> {
    const rows = await this.prisma.mailboxMessage.findMany({
      where: {
        ...(params.accountId === undefined
          ? {}
          : { accountId: params.accountId }),
        ...(params.folderPath === undefined
          ? {}
          : { folder: { folderPath: params.folderPath } }),
      },
      include: FOLDER_INCLUDE,
      omit: { rawBody: true },
      orderBy: { eventSeq: "desc" },
      ...(params.limit === undefined ? {} : { take: params.limit }),
    });
    return rows.map((row) => mapMessage(row));
  }

  async insertMessageWithEvent(params: UpsertMailboxMessageParams): Promise<{
    readonly message: MailboxMessageRecord;
    readonly event: MailboxEventRecord;
  }> {
    return this.prisma.$transaction((tx) =>
      createMessageWithArrivedEvent(tx, params),
    );
  }

  async moveMessageWithEvent(params: {
    readonly messageId: string;
    readonly targetFolderId: string;
    readonly targetFolderPath: string;
    readonly newUid: number;
    readonly newProviderMessageId?: string | null | undefined;
  }): Promise<{
    readonly message: MailboxMessageRecord;
    readonly event: MailboxEventRecord;
  }> {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.mailboxMessage.findUnique({
        where: { id: params.messageId },
        include: FOLDER_INCLUDE,
      });
      if (existing === null) {
        throw new Error(`MailboxMessage ${params.messageId} not found`);
      }
      return moveExistingMessageInTx(tx, existing, {
        targetFolderId: params.targetFolderId,
        targetFolderPath: params.targetFolderPath,
        newUid: params.newUid,
        newProviderMessageId: params.newProviderMessageId,
      });
    });
  }

  /**
   * Atomically inserts a new message (emitting `message.arrived`) or moves an
   * existing message identified by `(accountId, stableKey)` when its folder or
   * UID changed (emitting `message.moved` with a monotonic `eventSeq`).
   */
  async upsertMessage(
    params: UpsertMailboxMessageParams,
  ): Promise<UpsertMailboxMessageResult> {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.mailboxMessage.findUnique({
        where: {
          accountId_stableKey: {
            accountId: params.accountId,
            stableKey: params.parsed.stableKey,
          },
        },
        include: FOLDER_INCLUDE,
      });

      if (existing !== null) {
        if (
          existing.folderId === params.folderId &&
          existing.currentUid === params.currentUid
        ) {
          return {
            outcome: "unchanged",
            message: mapMessage(existing),
            event: undefined,
          };
        }
        const moved = await moveExistingMessageInTx(tx, existing, {
          targetFolderId: params.folderId,
          targetFolderPath: params.folderPath,
          newUid: params.currentUid,
        });
        return { outcome: "moved", ...moved };
      }

      const arrived = await createMessageWithArrivedEvent(tx, params);
      return { outcome: "arrived", ...arrived };
    });
  }

  async updateMessageProviderId(
    messageId: string,
    providerMessageId: string,
  ): Promise<void> {
    await this.prisma.mailboxMessage.update({
      where: { id: messageId },
      data: { providerMessageId },
      include: FOLDER_INCLUDE,
    });
  }

  async listEventsSince(
    sinceEventSeq: bigint,
    limit = 100,
  ): Promise<readonly MailboxEventRecord[]> {
    const rows = await this.prisma.mailboxEvent.findMany({
      where: { eventSeq: { gt: sinceEventSeq } },
      orderBy: { eventSeq: "asc" },
      take: limit,
    });
    return rows.map((row) => mapEvent(row));
  }

  async findActionLogByIdempotencyKey(
    idempotencyKey: string,
  ): Promise<MailboxActionLogRecord | undefined> {
    const row = await this.prisma.mailboxActionLog.findUnique({
      where: { idempotencyKey },
    });
    return row === null ? undefined : mapActionLog(row);
  }

  async createActionLog(
    entry: Omit<MailboxActionLogRecord, "id" | "appliedAt">,
  ): Promise<MailboxActionLogRecord> {
    const { actionLog } = await this.recordAction(entry);
    return actionLog;
  }

  /**
   * Idempotently records a consumer action log keyed by `idempotencyKey`.
   * Safe under concurrent writers: unique-constraint races return the winning
   * persisted row with `deduplicated: true`.
   */
  async recordAction(
    entry: Omit<MailboxActionLogRecord, "id" | "appliedAt">,
  ): Promise<{
    readonly deduplicated: boolean;
    readonly actionLog: MailboxActionLogRecord;
  }> {
    const existing = await this.prisma.mailboxActionLog.findUnique({
      where: { idempotencyKey: entry.idempotencyKey },
    });
    if (existing !== null) {
      return { deduplicated: true, actionLog: mapActionLog(existing) };
    }

    try {
      const created = await this.prisma.mailboxActionLog.create({
        data: {
          idempotencyKey: entry.idempotencyKey,
          accountId: entry.accountId,
          messageId: entry.messageId,
          previousFolder: entry.previousFolder,
          targetFolder: entry.targetFolder,
          reason: entry.reason,
          undoAction: { ...entry.undoAction },
          actorConsumerId: entry.actorConsumerId,
        },
      });
      return { deduplicated: false, actionLog: mapActionLog(created) };
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        const winner = await this.prisma.mailboxActionLog.findUnique({
          where: { idempotencyKey: entry.idempotencyKey },
        });
        if (winner !== null) {
          return { deduplicated: true, actionLog: mapActionLog(winner) };
        }
      }
      throw error;
    }
  }

  async listActionLogs(params?: {
    readonly accountId?: string | undefined;
    readonly limit?: number | undefined;
  }): Promise<readonly MailboxActionLogRecord[]> {
    const rows = await this.prisma.mailboxActionLog.findMany({
      ...(params?.accountId === undefined
        ? {}
        : { where: { accountId: params.accountId } }),
      orderBy: { appliedAt: "desc" },
      ...(params?.limit === undefined ? {} : { take: params.limit }),
    });
    return rows.map((row) => mapActionLog(row));
  }
}

/** Instantiates a `PrismaMailboxStore` connected to PostgreSQL via `DATABASE_URL`. */
export function createPrismaMailboxStore(
  connectionString: string,
): PrismaMailboxStore {
  const prisma = createMailboxPrismaClient(connectionString);
  return new PrismaMailboxStore(prisma);
}
