import type { Prisma, PrismaClient } from "#prisma/client.ts";
import type { Environment } from "@shepherdjerred/ops-model/support/contract.ts";
import {
  ScoutRejectionReasonSchema,
  type ScoutNotificationAttemptSchema,
  type ScoutNotificationSettlementSchema,
  type ScoutRejectionSchema,
} from "@shepherdjerred/ops-model/support/scout-notifications.ts";
import { scoutSourceEvent } from "@shepherdjerred/ops-model/support/scout.ts";
import type { z } from "zod";
import { sourceEventKey } from "./scout-receipts.ts";
import { lockScoutSenderPolicy } from "./scout-sender-policy.ts";

type Rejection = z.output<typeof ScoutRejectionSchema>;
type Attempt = z.output<typeof ScoutNotificationAttemptSchema>;
type Settlement = z.output<typeof ScoutNotificationSettlementSchema>;
type Sender = Pick<Rejection, "environment" | "requesterId">;
const receiptWindowMs = 5 * 60_000;
const rejectionWindowMs = 60_000;
const claimWindowMs = 2 * 60_000;

export async function queueScoutReceipt(
  tx: Prisma.TransactionClient,
  owner: Sender,
  messageId: string,
  intakeKey: string,
) {
  const where = { environment_requesterId: owner };
  const sender = await tx.scoutSenderPolicy.findUniqueOrThrow({ where });
  const now = new Date();
  if (
    sender.lastReceiptAt !== null &&
    now.getTime() - sender.lastReceiptAt.getTime() < receiptWindowMs
  )
    return;
  await tx.scoutNotification.create({
    data: {
      ...owner,
      messageId,
      sourceKey: `receipt:${intakeKey}`,
      kind: "receipt",
    },
  });
  await tx.scoutSenderPolicy.update({ where, data: { lastReceiptAt: now } });
}

export async function queueScoutRejection(db: PrismaClient, input: Rejection) {
  const { environment, requesterId, reason, sourceId } = input;
  const owner = { environment, requesterId };
  const eventId = scoutSourceEvent("DISCORD_DM", requesterId, sourceId);
  const intakeKey = sourceEventKey(
    "scout",
    environment,
    "scout-discord",
    eventId,
  );
  return await db.$transaction(async (tx) => {
    const where = await lockScoutSenderPolicy(tx, owner);
    // A retry, lost success receipt, or erased accepted event must never
    // produce a message that claims the original submission failed.
    const accepted = await tx.supportSourceEvent.findUnique({
      where: { key: intakeKey },
    });
    if (accepted !== null) return { queued: false };
    const sender = await tx.scoutSenderPolicy.findUniqueOrThrow({ where });
    const now = new Date();
    if (
      sender.lastFailureNoticeAt !== null &&
      now.getTime() - sender.lastFailureNoticeAt.getTime() < rejectionWindowMs
    )
      return { queued: false };
    const result = await tx.scoutNotification.createMany({
      data: {
        ...owner,
        reason,
        kind: "rejection",
        sourceKey: `rejection:${intakeKey}`,
      },
      skipDuplicates: true,
    });
    if (result.count === 0) return { queued: false };
    await tx.scoutSenderPolicy.update({
      where,
      data: { lastFailureNoticeAt: now },
    });
    return { queued: true };
  });
}

function staleBefore() {
  return new Date(Date.now() - claimWindowMs);
}

export async function claimScoutNotification(
  db: PrismaClient,
  environment: Environment,
) {
  return await db.$transaction(async (tx) => {
    await tx.scoutNotification.updateMany({
      where: {
        environment,
        state: "sending",
        claimedAt: { lte: staleBefore() },
      },
      data: { state: "unknown" },
      limit: 50,
    });
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM scout_notifications
      WHERE environment = ${environment} AND state = 'pending'
      ORDER BY created_at, id
      LIMIT 1 FOR UPDATE SKIP LOCKED
    `;
    const next = rows[0];
    if (next === undefined) return null;
    const attemptId = crypto.randomUUID();
    const { id, requesterId } = await tx.scoutNotification.update({
      where: { id: next.id },
      data: { state: "sending", attemptId, claimedAt: new Date() },
      select: { id: true, requesterId: true },
    });
    return { id, requesterId, attemptId };
  });
}

export async function checkScoutNotification(db: PrismaClient, input: Attempt) {
  const claimed = await db.scoutNotification.findFirst({
    where: { ...input, state: "sending", claimedAt: { gt: staleBefore() } },
    select: {
      kind: true,
      reason: true,
      sourceKey: true,
      message: { select: { caseNumber: true } },
      requesterId: true,
    },
  });
  if (claimed === null) return null;
  if (claimed.kind === "rejection") {
    const accepted = await db.supportSourceEvent.findUnique({
      where: { key: claimed.sourceKey.slice("rejection:".length) },
    });
    if (accepted !== null) return { kind: "skip" as const };
    return {
      kind: "rejection" as const,
      reason: ScoutRejectionReasonSchema.parse(claimed.reason),
    };
  }
  if (claimed.kind !== "receipt" || claimed.message === null)
    throw new Error("Invalid queued Scout receipt");
  const { environment } = input;
  const sender = await db.scoutSenderPolicy.findUnique({
    where: {
      environment_requesterId: {
        environment,
        requesterId: claimed.requesterId,
      },
    },
    select: { muted: true },
  });
  if (sender?.muted === true) return { kind: "skip" as const };
  const pending = await db.scoutAttachment.count({
    where: {
      environment,
      requesterId: claimed.requesterId,
      state: { in: ["PENDING", "FAILED"] },
      message: { caseNumber: claimed.message.caseNumber },
    },
  });
  return { kind: "receipt" as const, pendingScreenshots: pending > 0 };
}

export async function settleScoutNotification(
  db: PrismaClient,
  { state, ...attempt }: Settlement,
) {
  const result = await db.scoutNotification.updateMany({
    where: { ...attempt, state: "sending" },
    data: { state },
  });
  return { settled: result.count === 1 };
}
