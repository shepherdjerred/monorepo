import type { Prisma, PrismaClient } from "#generated/prisma/client.ts";
import type {
  AlertLedgerRepository,
  ClaimedHomeAssistantOutboxItem,
  ClaimedPendingEmail,
  EmailSendFailureInput,
  EmailSendSuccessInput,
  HomeAssistantSendFailureInput,
  HomeAssistantSendSuccessInput,
  IngestWebhookInput,
  IngestWebhookResult,
  OpenAlertCounts,
  PendingEmail,
  ReconcileSnapshotInput,
  ReconcileSnapshotResult,
  RetentionInput,
  RetentionResult,
} from "#application/ports";
import { openingEmail, type AlertOccurrenceRecord } from "#domain/alert";
import { PrismaReadRepository } from "#infrastructure/prisma-read-repository";
import { createPrismaClient } from "#infrastructure/prisma-client";
import { reconcileSnapshotRows } from "#infrastructure/prisma-reconcile";
import { ingestWebhookAlert } from "#infrastructure/prisma-webhook-ingest";
import {
  claimPendingEmailRows,
  markEmailFailedRow,
  markEmailSentRow,
} from "#infrastructure/prisma-email-claim";
import {
  claimPendingHaRows,
  markHaFailedRow,
  markHaSentRow,
} from "#infrastructure/prisma-ha-outbox";
import {
  cancelPendingEmails,
  type CancelPendingEmailsInput,
  type CancelPendingEmailsResult,
} from "#infrastructure/prisma-email-cancellation";
import {
  DeliveryIdSchema,
  OutboxIdSchema,
  SnapshotRunIdSchema,
  type AlertDetail,
  type AlertDetailInput,
  type AlertListInput,
  type AlertListResponse,
  type EventListInput,
  type EventListResponse,
  type Summary,
  type SummaryInput,
  type SystemStatus,
} from "#shared/schema";

const RECONCILIATION_TRANSACTION_MAX_WAIT_MS = 15_000;
const RECONCILIATION_TRANSACTION_TIMEOUT_MS = 60_000;
/**
 * PostgreSQL transaction-scoped advisory lock key for alert-ledger state
 * transitions (webhook ingest, snapshot reconciliation, and outbox claims).
 * Released automatically on COMMIT/ROLLBACK; does not block readers.
 */
const LEDGER_WRITE_LOCK_KEY = 7_341_001;
/**
 * Rows deleted per retention transaction. Small batches keep each transaction
 * hold short, so a large first prune never stalls reconciliation.
 */
const RETENTION_BATCH_SIZE = 1000;

async function acquireLedgerWriteLock(
  transaction: Prisma.TransactionClient,
): Promise<void> {
  await transaction.$executeRaw`SELECT pg_advisory_xact_lock(${LEDGER_WRITE_LOCK_KEY})`;
}

export function createPrismaRepository(
  databaseUrl: string,
): PrismaAlertLedgerRepository {
  return new PrismaAlertLedgerRepository(createPrismaClient(databaseUrl));
}

export function isLedgerOnlyReceiver(receiver: string): boolean {
  return receiver === "alerts-ledger-only";
}

export function shouldQueueWebhookEmail(input: {
  readonly emailEnabled: boolean;
  readonly receiver: string;
  readonly newlyNotifiedCount: number;
}): boolean {
  return (
    !isLedgerOnlyReceiver(input.receiver) &&
    input.emailEnabled &&
    input.newlyNotifiedCount > 0
  );
}

export class PrismaAlertLedgerRepository implements AlertLedgerRepository {
  readonly #prisma: PrismaClient;
  readonly #read: PrismaReadRepository;

  constructor(prisma: PrismaClient) {
    this.#prisma = prisma;
    this.#read = new PrismaReadRepository(prisma);
  }

  async ingestWebhook(input: IngestWebhookInput): Promise<IngestWebhookResult> {
    return this.#prisma.$transaction(async (transaction) => {
      await acquireLedgerWriteLock(transaction);
      const deliveryId = DeliveryIdSchema.parse(crypto.randomUUID());
      let opened = 0;
      let resolved = 0;
      const newlyNotified: AlertOccurrenceRecord[] = [];
      const observedOccurrenceIds = new Set<string>();
      const ledgerOnlyReceiver = isLedgerOnlyReceiver(input.payload.receiver);
      for (const alert of input.payload.alerts) {
        const result = await ingestWebhookAlert(
          transaction,
          alert,
          input.receivedAtNs,
          { suppressEmail: ledgerOnlyReceiver },
        );
        opened += result.opened;
        resolved += result.resolved;
        if (result.occurrenceId !== undefined) {
          observedOccurrenceIds.add(result.occurrenceId);
        }
        if (result.notified !== null) newlyNotified.push(result.notified);
      }

      await transaction.webhookDelivery.create({
        data: {
          id: deliveryId,
          receivedAtNs: input.receivedAtNs,
          groupKey: input.payload.groupKey,
          status: input.payload.status,
          receiver: input.payload.receiver,
          truncatedAlerts: input.payload.truncatedAlerts,
          ...(input.payload.notification_reason === undefined
            ? {}
            : { notificationReason: input.payload.notification_reason }),
          payloadHash: input.payloadHash,
          occurrenceIds: [...observedOccurrenceIds],
          rawPayload: input.rawPayload,
          rawExpiresAtNs: input.rawExpiresAtNs,
          occurrenceLinks: {
            create: [...observedOccurrenceIds].map((linkedOccurrenceId) => ({
              occurrence: { connect: { id: linkedOccurrenceId } },
            })),
          },
        },
      });

      // Standalone truncation emails are suppressed: 15s Alertmanager snapshot
      // reconciliation already syncs every active alert into the ledger, and
      // `alerts-ledger-only` deliveries never open incident emails.
      let emailQueued = false;
      if (
        shouldQueueWebhookEmail({
          emailEnabled: input.emailEnabled,
          receiver: input.payload.receiver,
          newlyNotifiedCount: newlyNotified.length,
        })
      ) {
        const outboxId = OutboxIdSchema.parse(crypto.randomUUID());
        const message = openingEmail(
          newlyNotified,
          input.payload.truncatedAlerts,
          outboxId,
        );
        await transaction.emailOutbox.create({
          data: {
            id: outboxId,
            createdAtNs: input.receivedAtNs,
            nextAttemptAtNs: input.receivedAtNs,
            messageId: `<alerts-${deliveryId}@sjer.red>`,
            deliveryId,
            occurrenceIds: newlyNotified.map((alert) => alert.id),
            subject: message.subject,
            htmlBody: message.htmlBody,
            plainBody: message.plainBody,
          },
        });
        emailQueued = true;
      }
      return { deliveryId, opened, resolved, emailQueued };
    });
  }

  async reconcileSnapshot(
    input: ReconcileSnapshotInput,
  ): Promise<ReconcileSnapshotResult> {
    return this.#prisma.$transaction(
      async (transaction) => {
        await acquireLedgerWriteLock(transaction);
        return reconcileSnapshotRows(transaction, input);
      },
      {
        maxWait: RECONCILIATION_TRANSACTION_MAX_WAIT_MS,
        timeout: RECONCILIATION_TRANSACTION_TIMEOUT_MS,
      },
    );
  }

  async recordSnapshotFailure(
    startedAtNs: bigint,
    completedAtNs: bigint,
    error: string,
  ): Promise<void> {
    await this.#prisma.snapshotRun.create({
      data: {
        id: SnapshotRunIdSchema.parse(crypto.randomUUID()),
        startedAtNs,
        completedAtNs,
        status: "error",
        activeCount: 0,
        openedCount: 0,
        resolvedCount: 0,
        error,
      },
    });
  }

  async listAlerts(input: AlertListInput): Promise<AlertListResponse> {
    return this.#read.listAlerts(input);
  }

  async getAlert(input: AlertDetailInput): Promise<AlertDetail | null> {
    return this.#read.getAlert(input);
  }

  async listEvents(input: EventListInput): Promise<EventListResponse> {
    return this.#read.listEvents(input);
  }

  async summary(input?: SummaryInput): Promise<Summary> {
    return this.#read.summary(input);
  }

  openCounts(): Promise<OpenAlertCounts> {
    return this.#read.openCounts();
  }

  async checkDatabase(): Promise<void> {
    await this.#prisma.snapshotRun.findFirst({ select: { id: true } });
  }

  async systemStatus(
    emailEnabled: boolean,
    nowNs: bigint,
  ): Promise<SystemStatus> {
    return this.#read.systemStatus(emailEnabled, nowNs);
  }

  async pendingEmails(
    nowNs: bigint,
    limit: number,
  ): Promise<readonly PendingEmail[]> {
    const rows = await this.#prisma.emailOutbox.findMany({
      where: {
        sentAtNs: null,
        canceledAtNs: null,
        nextAttemptAtNs: { lte: nowNs },
      },
      orderBy: { nextAttemptAtNs: "asc" },
      take: limit,
      select: {
        id: true,
        messageId: true,
        subject: true,
        htmlBody: true,
        plainBody: true,
        attemptCount: true,
      },
    });
    return rows.map(({ plainBody, ...row }) => ({
      ...row,
      ...(plainBody === null ? {} : { plainBody }),
    }));
  }

  async claimPendingEmails(
    nowNs: bigint,
    limit: number,
    sendingAtNs: bigint,
  ): Promise<readonly ClaimedPendingEmail[]> {
    return this.#prisma.$transaction(async (transaction) => {
      await acquireLedgerWriteLock(transaction);
      return claimPendingEmailRows(transaction, nowNs, limit, sendingAtNs);
    });
  }

  async cancelPendingEmails(
    input: CancelPendingEmailsInput,
  ): Promise<CancelPendingEmailsResult> {
    return this.#prisma.$transaction(async (transaction) => {
      await acquireLedgerWriteLock(transaction);
      return cancelPendingEmails(transaction, input);
    });
  }

  async markEmailSent(input: EmailSendSuccessInput): Promise<void> {
    await this.#prisma.$transaction((transaction) =>
      markEmailSentRow(transaction, input),
    );
  }

  async markEmailFailed(input: EmailSendFailureInput): Promise<void> {
    await this.#prisma.$transaction((transaction) =>
      markEmailFailedRow(transaction, input),
    );
  }

  async claimPendingHomeAssistantNotifications(
    nowNs: bigint,
    limit: number,
    sendingAtNs: bigint,
  ): Promise<readonly ClaimedHomeAssistantOutboxItem[]> {
    return this.#prisma.$transaction(async (transaction) => {
      await acquireLedgerWriteLock(transaction);
      return claimPendingHaRows(transaction, nowNs, limit, sendingAtNs);
    });
  }

  async markHomeAssistantSent(
    input: HomeAssistantSendSuccessInput,
  ): Promise<void> {
    await this.#prisma.$transaction((transaction) =>
      markHaSentRow(transaction, input),
    );
  }

  async markHomeAssistantFailed(
    input: HomeAssistantSendFailureInput,
  ): Promise<void> {
    await this.#prisma.$transaction((transaction) =>
      markHaFailedRow(transaction, input),
    );
  }

  async purgeExpiredRecords(input: RetentionInput): Promise<RetentionResult> {
    return {
      webhookDeliveries: await this.#deleteInBatches((transaction) =>
        this.#deleteExpiredDeliveries(transaction, input.nowNs),
      ),
      snapshotRuns: await this.#deleteInBatches((transaction) =>
        this.#deleteExpiredSnapshotRuns(transaction, input.snapshotRunCutoffNs),
      ),
    };
  }

  async #deleteInBatches(
    deleteBatch: (transaction: Prisma.TransactionClient) => Promise<number>,
  ): Promise<number> {
    let total = 0;
    for (;;) {
      const deleted = await this.#prisma.$transaction(deleteBatch);
      total += deleted;
      if (deleted < RETENTION_BATCH_SIZE) return total;
    }
  }

  /**
   * Expired deliveries go entirely, not just their raw payload. Their
   * occurrence links cascade through the foreign key.
   */
  async #deleteExpiredDeliveries(
    transaction: Prisma.TransactionClient,
    nowNs: bigint,
  ): Promise<number> {
    const rows = await transaction.webhookDelivery.findMany({
      where: { rawExpiresAtNs: { lte: nowNs } },
      select: { id: true },
      take: RETENTION_BATCH_SIZE,
    });
    if (rows.length === 0) return 0;
    const deleted = await transaction.webhookDelivery.deleteMany({
      where: { id: { in: rows.map((row) => row.id) } },
    });
    return deleted.count;
  }

  /**
   * Snapshot runs are only read for the latest run and the latest successful
   * run, which are always kept so status and liveness survive any outage.
   */
  async #deleteExpiredSnapshotRuns(
    transaction: Prisma.TransactionClient,
    cutoffNs: bigint,
  ): Promise<number> {
    const latest = await Promise.all([
      transaction.snapshotRun.findFirst({
        orderBy: { completedAtNs: "desc" },
        select: { id: true },
      }),
      transaction.snapshotRun.findFirst({
        where: { status: "success" },
        orderBy: { completedAtNs: "desc" },
        select: { id: true },
      }),
    ]);
    const keep = latest.flatMap((row) => (row === null ? [] : [row.id]));
    const rows = await transaction.snapshotRun.findMany({
      where: { completedAtNs: { lt: cutoffNs }, id: { notIn: keep } },
      select: { id: true },
      take: RETENTION_BATCH_SIZE,
    });
    if (rows.length === 0) return 0;
    const deleted = await transaction.snapshotRun.deleteMany({
      where: { id: { in: rows.map((row) => row.id) } },
    });
    return deleted.count;
  }

  async disconnect(): Promise<void> {
    await this.#prisma.$disconnect();
  }
}
