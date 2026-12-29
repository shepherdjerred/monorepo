import type { PrismaClient } from "#generated/prisma/client.ts";
import type { AdminMessageSummary } from "@shepherdjerred/mail/shared/contract.ts";
import {
  parseMessageProtocol,
  parseMessageStatus,
  parseRecipientsJson,
} from "@shepherdjerred/mail/server/schema.ts";
import {
  formatCancelError,
  normalizeIdempotencyKey,
  resolveAttemptTransition,
  type CancelMessageResult,
  type ClaimedMessage,
  type EnqueueMessageInput,
  type EnqueueMessageResult,
  type RecordAttemptInput,
  type RetryMessageResult,
} from "@shepherdjerred/mail/server/store-types.ts";
import { queryPostgresMessageDetail } from "./queries.ts";
import {
  isPrismaUniqueViolation,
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

export async function enqueuePostgresMessage(
  prisma: PrismaClient,
  input: EnqueueMessageInput,
  nowIso: string,
): Promise<EnqueueMessageResult> {
  const normalizedKey = normalizeIdempotencyKey(input.idempotencyKey);

  try {
    return await prisma.$transaction(async (tx) => {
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
      const winner = await prisma.message.findFirst({
        where: { clientId: input.clientId, idempotencyKey: normalizedKey },
      });
      if (winner !== null) {
        return { message: mapPrismaMessageSummary(winner), deduplicated: true };
      }
    }
    throw error;
  }
}

export async function claimNextDuePostgresMessage(
  prisma: PrismaClient,
  nowIso: string,
): Promise<ClaimedMessage | null> {
  const [claimed] = await prisma.$queryRaw<ClaimedRow[]>`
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

export async function recordPostgresAttempt(
  prisma: PrismaClient,
  input: RecordAttemptInput,
): Promise<AdminMessageSummary> {
  return await prisma.$transaction(async (tx) => {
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

export async function retryPostgresMessage(
  prisma: PrismaClient,
  id: string,
  nowIso: string,
): Promise<RetryMessageResult> {
  return await prisma.$transaction(async (tx) => {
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

export async function cancelPostgresMessage(
  prisma: PrismaClient,
  id: string,
  nowIso: string,
  reason?: string,
): Promise<CancelMessageResult> {
  const errorText = formatCancelError(reason);
  return await prisma.$transaction(async (tx) => {
    const updated = await tx.message.updateMany({
      where: {
        id,
        status: { in: ["queued", "retrying"] },
      },
      data: {
        status: "failed",
        claimedAt: null,
        failedAt: nowIso,
        lastError: errorText,
        updatedAt: nowIso,
      },
    });

    if (updated.count === 0) {
      const existing = await tx.message.findUnique({ where: { id } });
      if (existing === null) {
        return { kind: "not_found" };
      }
      return {
        kind: "invalid_status",
        status: parseMessageStatus(existing.status),
      };
    }

    const detail = await queryPostgresMessageDetail(tx, id);
    return detail === null
      ? { kind: "not_found" }
      : { kind: "ok", message: detail };
  }, WRITE_TRANSACTION);
}
