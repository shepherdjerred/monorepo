import type { Prisma, PrismaClient } from "#prisma/client.ts";
import type { Environment } from "@shepherdjerred/ops-model/support/contract.ts";
import type {
  ScoutAttachmentAttemptSchema,
  ScoutAttachmentRefSchema,
  ScoutAttachmentSettlementSchema,
} from "@shepherdjerred/ops-model/support/scout-attachments.ts";
import type { z } from "zod";
import { SupportStoreError } from "./primitives.ts";
import {
  consumeScoutUploadBudget,
  lockScoutSenderPolicy,
} from "./scout-sender-policy.ts";

type Attempt = z.output<typeof ScoutAttachmentAttemptSchema>;
type Settlement = z.output<typeof ScoutAttachmentSettlementSchema>;
const maxArchiveAttempts = 3n;
const leaseMs = 2 * 60_000;

function jobKey({ environment, objectKey, kind }: Omit<Attempt, "attemptId">) {
  return { environment_objectKey_kind: { environment, objectKey, kind } };
}

function activeLease({ environment, objectKey, kind, attemptId }: Attempt) {
  return {
    ...jobKey({ environment, objectKey, kind }),
    attemptId,
    availableAt: { gt: new Date() },
  };
}

export async function claimScoutAttachmentJob(
  db: PrismaClient,
  environment: Environment,
) {
  await db.scoutAttachment.deleteMany({
    where: { environment, expiresAt: { lte: new Date() }, messageId: null },
    limit: 25,
  });
  return await db.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<
      { objectKey: string; kind: Attempt["kind"] }[]
    >`
      SELECT object_key AS "objectKey", kind
      FROM scout_attachment_jobs
      WHERE environment = ${environment} AND available_at <= now()
      ORDER BY available_at, object_key, kind
      LIMIT 1 FOR UPDATE SKIP LOCKED
    `;
    const candidate = rows[0];
    if (candidate === undefined) return null;
    const attemptId = crypto.randomUUID();
    const job = await tx.scoutAttachmentJob.update({
      where: jobKey({ environment, ...candidate }),
      data: {
        attemptId,
        attempts: { increment: 1n },
        availableAt: new Date(Date.now() + leaseMs),
      },
    });
    return { ...candidate, attemptId, requesterId: job.requesterId };
  });
}

export async function checkScoutAttachmentJob(
  db: PrismaClient,
  input: Attempt,
) {
  const job = await db.scoutAttachmentJob.findUnique({
    where: activeLease(input),
  });
  if (job === null) return null;
  if (input.kind === "delete")
    return { kind: input.kind, objectKey: job.objectKey };
  if (job.attachmentId === null || job.sourceUrl === null)
    throw new Error("Archive job has no attachment or source");
  const file = await db.scoutAttachment.findUnique({
    where: {
      environment_id: { environment: input.environment, id: job.attachmentId },
    },
    select: { contentType: true, id: true, state: true },
  });
  if (file?.state !== "PENDING") return null;
  return {
    kind: input.kind,
    objectKey: job.objectKey,
    sourceUrl: job.sourceUrl,
    contentType: file.contentType,
    exhausted: job.attempts > maxArchiveAttempts,
  };
}

function retryAt(attempts: bigint): Date {
  const exponent = attempts > 12n ? 12 : Number(attempts);
  return new Date(Date.now() + Math.min(30 * 60_000, 1000 * 2 ** exponent));
}

async function settleArchive(
  tx: Prisma.TransactionClient,
  job: { environment: string; attachmentId: string | null; attempts: bigint },
  input: Settlement,
) {
  if (job.attachmentId === null)
    throw new Error("Archive job has no attachment");
  const stored = input.outcome.status === "stored";
  const where = {
    environment_id: { environment: job.environment, id: job.attachmentId },
  };
  if (input.outcome.status === "retry" && job.attempts < maxArchiveAttempts) {
    await tx.scoutAttachmentJob.update({
      where: activeLease(input),
      data: { availableAt: retryAt(job.attempts), attemptId: null },
    });
    return;
  }
  await tx.scoutAttachment.update({
    where,
    data:
      input.outcome.status === "stored"
        ? {
            state: "STORED",
            size: input.outcome.size,
            digest: input.outcome.digest,
          }
        : { state: "FAILED" },
  });
  if (stored) {
    await tx.scoutAttachmentJob.delete({ where: activeLease(input) });
    return;
  }
  await tx.scoutAttachmentJob.update({
    where: activeLease(input),
    data: { availableAt: null, attemptId: null },
  });
}

export async function settleScoutAttachmentJob(
  db: PrismaClient,
  input: Settlement,
) {
  return await db.$transaction(async (tx) => {
    const candidate = await tx.scoutAttachmentJob.findUnique({
      where: activeLease(input),
    });
    if (candidate === null) return { settled: false };
    await lockScoutSenderPolicy(tx, {
      environment: input.environment,
      requesterId: candidate.requesterId,
    });
    const job = await tx.scoutAttachmentJob.findUnique({
      where: activeLease(input),
    });
    if (job === null) return { settled: false };
    if (input.kind === "archive") await settleArchive(tx, job, input);
    else if (input.outcome.status === "retry") {
      await tx.scoutAttachmentJob.update({
        where: activeLease(input),
        data: { availableAt: retryAt(job.attempts), attemptId: null },
      });
    } else {
      await tx.scoutAttachmentJob.delete({ where: activeLease(input) });
    }
    return { settled: true };
  });
}

export async function retryScoutArchive(
  db: PrismaClient,
  input: z.output<typeof ScoutAttachmentRefSchema>,
) {
  return await db.$transaction(async (tx) => {
    await lockScoutSenderPolicy(tx, input);
    const file = await tx.scoutAttachment.findFirst({
      where: { ...input, state: "FAILED", messageId: { not: null } },
      select: { objectKey: true },
    });
    if (file === null)
      throw new SupportStoreError("NOT_FOUND", "Failed screenshot not found");
    const { environment, id } = input;
    const now = new Date();
    await consumeScoutUploadBudget(tx, input, 1, now);
    const { count } = await tx.scoutAttachmentJob.updateMany({
      where: {
        environment,
        objectKey: file.objectKey,
        kind: "archive",
        availableAt: null,
      },
      data: { availableAt: now, attempts: 0n },
    });
    if (count === 0)
      throw new SupportStoreError(
        "NOT_FOUND",
        "Screenshot source is no longer available",
      );
    await tx.scoutAttachment.update({
      where: { environment_id: { environment, id } },
      data: { state: "PENDING" },
    });
    return { queued: true };
  });
}
