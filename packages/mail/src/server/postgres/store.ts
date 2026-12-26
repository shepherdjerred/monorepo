import type { PrismaClient } from "#generated/prisma/client.ts";
import type {
  AdminMessageDetail,
  AdminMessageSummary,
  AdminMessagesResponse,
  AdminOverviewResponse,
  MessageReceiptResponse,
  MessageStatus,
} from "@shepherdjerred/mail/shared/contract.ts";
import {
  MAIL_DEFAULT_PRUNE_LIMIT,
  MAIL_DEFAULT_RETENTION_DAYS,
  MAIL_MS_PER_DAY,
  type CancelMessageOptions,
  type CancelMessageResult,
  type ClaimedMessage,
  type EnqueueMessageInput,
  type EnqueueMessageResult,
  type ListMessagesFilter,
  type MailRepository,
  type MailStoreOpenOptions,
  type RecordAttemptInput,
  type RelayOverviewMetadata,
  type RetryMessageResult,
} from "@shepherdjerred/mail/server/store-types.ts";
import {
  cancelPostgresMessage,
  claimNextDuePostgresMessage,
  enqueuePostgresMessage,
  recordPostgresAttempt,
  retryPostgresMessage,
} from "./mutations.ts";
import {
  queryPostgresMailOverview,
  queryPostgresMessageDetail,
  queryPostgresMessageList,
  queryPostgresStatusCounts,
} from "./queries.ts";
import {
  createMailPrismaClient,
  mapPrismaMessageReceipt,
  mapPrismaMessageSummary,
} from "./sql.ts";

/**
 * Mail's PostgreSQL outbox and delivery-attempt store backed by Prisma 7 and
 * `@prisma/adapter-pg`. Preserves exact SQLite contract semantics including
 * raw MIME `BYTEA` payloads, `(client_id, idempotency_key)` deduplication,
 * atomic `FOR UPDATE SKIP LOCKED` claim/lease transitions, crash recovery,
 * bounded retention pruning, and delivery-attempt ledgers.
 */
export class PostgresMailStore implements MailRepository {
  #closed = false;

  private constructor(
    private readonly prisma: PrismaClient,
    private readonly ownsClient: boolean,
  ) {}

  static async connect(
    databaseUrl: string,
    options?: MailStoreOpenOptions,
  ): Promise<PostgresMailStore> {
    const prisma = createMailPrismaClient(databaseUrl);
    try {
      return await PostgresMailStore.initialize(prisma, true, options);
    } catch (error) {
      await prisma.$disconnect();
      throw error;
    }
  }

  static async fromClient(
    prisma: PrismaClient,
    options?: MailStoreOpenOptions & {
      readonly runStartupHousekeeping?: boolean;
    },
  ): Promise<PostgresMailStore> {
    if (options?.runStartupHousekeeping === false) {
      return new PostgresMailStore(prisma, false);
    }
    return await PostgresMailStore.initialize(prisma, false, options);
  }

  private static async initialize(
    prisma: PrismaClient,
    ownsClient: boolean,
    options?: MailStoreOpenOptions,
  ): Promise<PostgresMailStore> {
    const store = new PostgresMailStore(prisma, ownsClient);
    const nowIso = options?.nowIso ?? new Date().toISOString();
    const retentionDays = options?.retentionDays ?? MAIL_DEFAULT_RETENTION_DAYS;
    await store.recoverStrandedSending(nowIso);
    await store.pruneExpired(retentionDays, nowIso, MAIL_DEFAULT_PRUNE_LIMIT);
    return store;
  }

  async close(): Promise<void> {
    if (!this.#closed) {
      this.#closed = true;
      if (this.ownsClient) {
        await this.prisma.$disconnect();
      }
    }
  }

  async ping(): Promise<boolean> {
    if (this.#closed) {
      return false;
    }
    try {
      const [row] = await this.prisma.$queryRaw<
        { readonly alive: number }[]
      >`SELECT 1 AS alive`;
      return row?.alive === 1;
    } catch {
      return false;
    }
  }

  async recoverStrandedSending(
    nowIso = new Date().toISOString(),
  ): Promise<number> {
    const updated = await this.prisma.message.updateMany({
      where: { status: "sending" },
      data: {
        status: "retrying",
        nextAttemptAt: nowIso,
        claimedAt: null,
        updatedAt: nowIso,
      },
    });
    return updated.count;
  }

  async pruneExpired(
    retentionDays: number,
    nowIso = new Date().toISOString(),
    limit = MAIL_DEFAULT_PRUNE_LIMIT,
  ): Promise<number> {
    if (retentionDays <= 0 || limit <= 0) {
      return 0;
    }
    const cutoffIso = new Date(
      new Date(nowIso).getTime() - retentionDays * MAIL_MS_PER_DAY,
    ).toISOString();
    return await this.prisma.$executeRaw`
      DELETE FROM messages
      WHERE id IN (
        SELECT id FROM messages
        WHERE status IN ('sent', 'failed') AND created_at < ${cutoffIso}
        ORDER BY created_at ASC
        LIMIT ${limit}
      )
    `;
  }

  async findByIdempotencyKey(
    clientId: string,
    idempotencyKey: string,
  ): Promise<AdminMessageSummary | null> {
    const row = await this.prisma.message.findFirst({
      where: { clientId, idempotencyKey },
    });
    return row === null ? null : mapPrismaMessageSummary(row);
  }

  async enqueueMessage(
    input: EnqueueMessageInput,
  ): Promise<EnqueueMessageResult> {
    const nowIso = input.nowIso ?? new Date().toISOString();
    const retentionDays = input.retentionDays ?? MAIL_DEFAULT_RETENTION_DAYS;
    await this.pruneExpired(retentionDays, nowIso, MAIL_DEFAULT_PRUNE_LIMIT);
    return await enqueuePostgresMessage(this.prisma, input, nowIso);
  }

  async countClientMessagesSince(
    clientId: string,
    sinceIso: string,
  ): Promise<number> {
    return await this.prisma.message.count({
      where: {
        clientId,
        createdAt: { gte: sinceIso },
      },
    });
  }

  async claimNextDue(
    nowIso = new Date().toISOString(),
  ): Promise<ClaimedMessage | null> {
    return await claimNextDuePostgresMessage(this.prisma, nowIso);
  }

  async nextDueTimestamp(): Promise<string | null> {
    const [row] = await this.prisma.$queryRaw<
      { readonly nextDue: string | null }[]
    >`SELECT MIN(next_attempt_at) AS "nextDue" FROM messages WHERE status IN ('queued', 'retrying')`;
    return row?.nextDue ?? null;
  }

  async recordAttempt(input: RecordAttemptInput): Promise<AdminMessageSummary> {
    return await recordPostgresAttempt(this.prisma, input);
  }

  async retryMessage(
    id: string,
    nowIso = new Date().toISOString(),
  ): Promise<RetryMessageResult> {
    return await retryPostgresMessage(this.prisma, id, nowIso);
  }

  async cancelMessage(
    id: string,
    options?: CancelMessageOptions,
  ): Promise<CancelMessageResult> {
    const nowIso = options?.nowIso ?? new Date().toISOString();
    return await cancelPostgresMessage(
      this.prisma,
      id,
      nowIso,
      options?.reason,
    );
  }

  async getReceipt(
    clientId: string,
    id: string,
  ): Promise<MessageReceiptResponse | null> {
    const row = await this.prisma.message.findFirst({
      where: { id, clientId },
    });
    return row === null ? null : mapPrismaMessageReceipt(row);
  }

  async statusCounts(): Promise<Record<MessageStatus, number>> {
    return await queryPostgresStatusCounts(this.prisma);
  }

  async getOverview(
    relay: RelayOverviewMetadata,
    configuredClientIds: readonly string[] = [],
    nowIso = new Date().toISOString(),
  ): Promise<AdminOverviewResponse> {
    return await queryPostgresMailOverview(
      this.prisma,
      relay,
      configuredClientIds,
      nowIso,
    );
  }

  async listMessages(
    filter: ListMessagesFilter = {},
  ): Promise<AdminMessagesResponse> {
    return await queryPostgresMessageList(this.prisma, filter);
  }

  async getMessageDetail(id: string): Promise<AdminMessageDetail | null> {
    return await queryPostgresMessageDetail(this.prisma, id);
  }
}
