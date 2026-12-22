import { PrismaPg } from "@prisma/adapter-pg";
import { Prisma, PrismaClient } from "#generated/prisma/client.ts";
import {
  AttemptOutcomeSchema,
  type AdminMessageDetail,
  type AdminMessageSummary,
  type DeliveryAttempt,
  type MessageReceiptResponse,
} from "@shepherdjerred/mail/shared/contract.ts";
import {
  parseHeadersJson,
  parseMessageProtocol,
  parseMessageStatus,
  parseRecipientsJson,
} from "@shepherdjerred/mail/server/schema.ts";

export type Db = PrismaClient | Prisma.TransactionClient;
export type Sql = Prisma.Sql;
export const sql = Prisma.sql;
export const join = Prisma.join;
export const empty = Prisma.empty;

export function createMailPrismaClient(databaseUrl: string): PrismaClient {
  return new PrismaClient({
    adapter: new PrismaPg({ connectionString: databaseUrl }),
  });
}

/**
 * Converts any `Uint8Array` (including Buffer views backed by a pooled
 * ArrayBuffer) into an exact `Uint8Array<ArrayBuffer>` accepted by Prisma 7's
 * `Bytes` column type.
 */
export function toPrismaBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

export function toNumber(value: bigint | number): number {
  const result = Number(value);
  if (!Number.isSafeInteger(result)) {
    throw new TypeError(`Database integer out of safe range: ${String(value)}`);
  }
  return result;
}

export type PrismaMessageFields = {
  readonly id: string;
  readonly clientId: string;
  readonly protocol: string;
  readonly idempotencyKey: string | null;
  readonly rfcMessageId: string;
  readonly mailFrom: string;
  readonly rcptToJson: string;
  readonly fromHeader: string;
  readonly toHeader: string;
  readonly subject: string;
  readonly tag: string | null;
  readonly plainBody: string | null;
  readonly htmlBody: string | null;
  readonly headersJson: string;
  readonly sizeBytes: number;
  readonly status: string;
  readonly attemptCount: number;
  readonly nextAttemptAt: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly sentAt: string | null;
  readonly failedAt: string | null;
  readonly lastSmtpCode: number | null;
  readonly lastSmtpResponse: string | null;
  readonly lastError: string | null;
};

export type PrismaDeliveryAttemptFields = {
  readonly id: number;
  readonly attemptNumber: number;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly durationMs: number;
  readonly outcome: string;
  readonly smtpCode: number | null;
  readonly smtpResponse: string | null;
  readonly error: string | null;
};

export function mapPrismaMessageSummary(
  row: PrismaMessageFields,
): AdminMessageSummary {
  return {
    id: row.id,
    clientId: row.clientId,
    protocol: parseMessageProtocol(row.protocol),
    rfcMessageId: row.rfcMessageId,
    mailFrom: row.mailFrom,
    recipients: parseRecipientsJson(row.rcptToJson),
    fromHeader: row.fromHeader,
    toHeader: row.toHeader,
    subject: row.subject,
    tag: row.tag,
    sizeBytes: row.sizeBytes,
    status: parseMessageStatus(row.status),
    attemptCount: row.attemptCount,
    nextAttemptAt: row.nextAttemptAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    sentAt: row.sentAt,
    failedAt: row.failedAt,
    lastSmtpCode: row.lastSmtpCode,
    lastSmtpResponse: row.lastSmtpResponse,
    lastError: row.lastError,
  };
}

export function mapPrismaDeliveryAttempt(
  row: PrismaDeliveryAttemptFields,
): DeliveryAttempt {
  return {
    id: row.id,
    attemptNumber: row.attemptNumber,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    durationMs: row.durationMs,
    outcome: AttemptOutcomeSchema.parse(row.outcome),
    smtpCode: row.smtpCode,
    smtpResponse: row.smtpResponse,
    error: row.error,
  };
}

export function mapPrismaMessageDetail(
  row: PrismaMessageFields,
  attempts: readonly PrismaDeliveryAttemptFields[],
): AdminMessageDetail {
  return {
    ...mapPrismaMessageSummary(row),
    idempotencyKey: row.idempotencyKey,
    plainBody: row.plainBody,
    htmlBody: row.htmlBody,
    headers: parseHeadersJson(row.headersJson),
    attempts: attempts.map((attempt) => mapPrismaDeliveryAttempt(attempt)),
  };
}

export function mapPrismaMessageReceipt(
  row: PrismaMessageFields,
): MessageReceiptResponse {
  return {
    id: row.id,
    rfcMessageId: row.rfcMessageId,
    status: parseMessageStatus(row.status),
    recipients: parseRecipientsJson(row.rcptToJson),
    tag: row.tag,
    createdAt: row.createdAt,
    sentAt: row.sentAt,
    failedAt: row.failedAt,
    lastSmtpCode: row.lastSmtpCode,
    error: row.lastError,
  };
}

export function isPrismaUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002"
  );
}
