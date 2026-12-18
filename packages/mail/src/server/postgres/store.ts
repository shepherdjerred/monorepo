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
  parseMessageProtocol,
  parseMessageStatus,
  parseRecipientsJson,
} from "@shepherdjerred/mail/server/schema.ts";
import type {
  ListMessagesFilter,
  RelayOverviewMetadata,
} from "@shepherdjerred/mail/server/store-queries.ts";
import {
  MAIL_DEFAULT_PRUNE_LIMIT,
  MAIL_DEFAULT_RETENTION_DAYS,
  MAIL_MS_PER_DAY,
  normalizeIdempotencyKey,
  resolveAttemptTransition,
  type ClaimedMessage,
  type EnqueueMessageInput,
  type EnqueueMessageResult,
  type MailRepository,
  type MailStoreOpenOptions,
  type RecordAttemptInput,
  type RetryMessageResult,
} from "@shepherdjerred/mail/server/store-types.ts";
import {
  queryPostgresMailOverview,
  queryPostgresMessageDetail,
  queryPostgresMessageList,
  queryPostgresStatusCounts,
} from "./queries.ts";
import {
  createMailPrismaClient,
  isPrismaUniqueViolation,
  mapPrismaMessageReceipt,
  mapPrismaMessageSummary,
  toPrismaBytes,
} from "./sql.ts";

const WRITE_TRANSACTION = { maxWait: 30_000, timeout: 60_000 } as const;

type ClaimedRow = {
  readonly id: string;
  readonly clientId: string;
  readonly protocol: string;
  readonly rfcMessageId: string;
  readonly mailFrom: string;
  readonly rcptToJson: string;
  readonly rawMime: Uint8Array;
  readonly attemptCount: number;
  readonly createdAt: string;
};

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

    const normalizedKey = normalizeIdempotencyKey(input.idempotencyKey);

    try {
      return await this.prisma.$transaction(async (tx) => {
        if (normalizedKey !== null) {
          const existing = await tx.message.findFirst({
            where: {
              clientId: input.clientId,
              idempotencyKey: normalizedKey,
            },
          });
          if (existing !== null) {
            return {
              message: mapPrismaMessageSummary(existing),
              deduplicated: true,
            };
          }
        }

        const id = crypto.randomUUID();
        const inserted = await tx.message.create({
          data: {
            id,
            clientId: input.clientId,
            protocol: input.protocol,
            idempotencyKey: normalizedKey,
            rfcMessageId: input.rfcMessageId,
            mailFrom: input.mailFrom,
            rcptToJson: JSON.stringify(input.recipients),
            fromHeader: input.fromHeader,
            toHeader: input.toHeader,
            subject: input.subject,
            tag: input.tag ?? null,
            plainBody: input.plainBody ?? null,
            htmlBody: input.htmlBody ?? null,
            headersJson: JSON.stringify(input.headers),
            rawMime: toPrismaBytes(input.rawMime),
            sizeBytes: input.rawMime.byteLength,
            status: "queued",
            attemptCount: 0,
            nextAttemptAt: nowIso,
            claimedAt: null,
            createdAt: nowIso,
            updatedAt: nowIso,
            sentAt: null,
            failedAt: null,
            lastSmtpCode: null,
            lastSmtpResponse: null,
            lastError: null,
          },
        });
        return {
          message: mapPrismaMessageSummary(inserted),
          deduplicated: false,
        };
      }, WRITE_TRANSACTION);
    } catch (error) {
      if (normalizedKey !== null && isPrismaUniqueViolation(error)) {
        const winner = await this.findByIdempotencyKey(
          input.clientId,
          normalizedKey,
        );
        if (winner !== null) {
          return { message: winner, deduplicated: true };
        }
      }
      throw error;
    }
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
    const [claimed] = await this.prisma.$queryRaw<ClaimedRow[]>`
      WITH next_msg AS (
        SELECT id FROM messages
        WHERE status IN ('queued', 'retrying') AND next_attempt_at <= ${nowIso}
        ORDER BY next_attempt_at ASC, created_at ASC
        LIMIT 1
        FOR UPDATE SKIP LOCKED
      )
      UPDATE messages m
      SET status = 'sending', claimed_at = ${nowIso}, updated_at = ${nowIso}
      FROM next_msg
      WHERE m.id = next_msg.id
      RETURNING
        m.id,
        m.client_id AS "clientId",
        m.protocol::text AS protocol,
        m.rfc_message_id AS "rfcMessageId",
        m.mail_from AS "mailFrom",
        m.rcpt_to_json AS "rcptToJson",
        m.raw_mime AS "rawMime",
        m.attempt_count AS "attemptCount",
        m.created_at AS "createdAt"
    `;
    if (claimed === undefined) {
      return null;
    }
    return {
      id: claimed.id,
      clientId: claimed.clientId,
      protocol: parseMessageProtocol(claimed.protocol),
      rfcMessageId: claimed.rfcMessageId,
      mailFrom: claimed.mailFrom,
      recipients: parseRecipientsJson(claimed.rcptToJson),
      rawMime: new Uint8Array(claimed.rawMime),
      attemptCount: claimed.attemptCount,
      createdAt: claimed.createdAt,
    };
  }

  async nextDueTimestamp(): Promise<string | null> {
    const [row] = await this.prisma.$queryRaw<
      { readonly nextDue: string | null }[]
    >`SELECT MIN(next_attempt_at) AS "nextDue" FROM messages WHERE status IN ('queued', 'retrying')`;
    return row?.nextDue ?? null;
  }

  async recordAttempt(input: RecordAttemptInput): Promise<AdminMessageSummary> {
    return await this.prisma.$transaction(async (tx) => {
      const existing = await tx.message.findUnique({
        where: { id: input.messageId },
      });
      if (existing === null) {
        throw new Error(
          `Unknown message id in recordAttempt: ${input.messageId}`,
        );
      }

      const transition = resolveAttemptTransition(existing, input);

      await tx.deliveryAttempt.create({
        data: {
          messageId: input.messageId,
          attemptNumber: transition.attemptNumber,
          startedAt: input.startedAt,
          finishedAt: input.finishedAt,
          durationMs: input.durationMs,
          outcome: input.outcome,
          smtpCode: transition.smtpCode,
          smtpResponse: transition.smtpResponse,
          error: transition.errorText,
        },
      });

      const updated = await tx.message.update({
        where: { id: input.messageId },
        data: {
          status: transition.nextStatus,
          attemptCount: transition.attemptNumber,
          nextAttemptAt: transition.nextAttemptAt,
          claimedAt: null,
          updatedAt: input.finishedAt,
          sentAt: transition.sentAt,
          failedAt: transition.failedAt,
          lastSmtpCode: transition.smtpCode,
          lastSmtpResponse: transition.smtpResponse,
          lastError: transition.errorText,
        },
      });

      return mapPrismaMessageSummary(updated);
    }, WRITE_TRANSACTION);
  }

  async retryMessage(
    id: string,
    nowIso = new Date().toISOString(),
  ): Promise<RetryMessageResult> {
    return await this.prisma.$transaction(async (tx) => {
      const existing = await tx.message.findUnique({ where: { id } });
      if (existing === null) {
        return { kind: "not_found" };
      }

      const status = parseMessageStatus(existing.status);
      if (status !== "failed" && status !== "retrying") {
        return { kind: "invalid_status", status };
      }

      await tx.message.update({
        where: { id },
        data: {
          status: "queued",
          nextAttemptAt: nowIso,
          claimedAt: null,
          failedAt: null,
          updatedAt: nowIso,
        },
      });

      const detail = await queryPostgresMessageDetail(tx, id);
      return detail === null
        ? { kind: "not_found" }
        : { kind: "ok", message: detail };
    }, WRITE_TRANSACTION);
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
