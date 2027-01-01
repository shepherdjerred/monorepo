import type { Prisma, PrismaClient } from "#prisma/client.ts";
import {
  caseId,
  type AdapterScope,
  type DeliveryCheckSchema,
  type DeliveryClaimSchema,
  type DeliveryWork,
  type ScoutReplyDeliveryPermission,
  type DeliveryUpdateSchema,
  type WriteReceipt,
} from "@shepherdjerred/ops-model/support/contract.ts";
import type { z } from "zod";
import {
  lockCase,
  recordEvent,
  signature,
  SupportStoreError,
  uniqueCollision,
} from "./primitives.ts";

const claimTimeoutMs = 15 * 60 * 1000;
const withBody = {
  message: { select: { body: true } },
} satisfies Prisma.SupportDeliveryInclude;

function work(
  row: Prisma.SupportDeliveryGetPayload<{ include: typeof withBody }>,
): DeliveryWork | null {
  if (row.state !== "sending") return null;
  if (row.attemptId === null)
    throw new Error("Claimed Support delivery has no attempt ID");
  return {
    id: row.id,
    attemptId: row.attemptId,
    caseId: caseId(row.caseNumber),
    body: row.message.body,
    conversationId: row.conversationId,
    requesterId: row.requesterId,
  };
}

function deliveryScope({ product, environment, channel }: AdapterScope) {
  return { product, environment, channel };
}

async function expireOne(db: PrismaClient, scope: AdapterScope): Promise<void> {
  const expired = await db.supportDelivery.findFirst({
    where: {
      ...deliveryScope(scope),
      state: "sending",
      claimedAt: { lt: new Date(Date.now() - claimTimeoutMs) },
    },
    orderBy: { claimedAt: "asc" },
    select: { id: true, attemptId: true },
  });
  if (expired === null) return;
  if (expired.attemptId === null)
    throw new Error("Claimed Support delivery has no attempt ID");
  // A disconnected worker may have already sent the reply. Never put it back in the queue.
  await settleDelivery(
    db,
    {
      ...scope,
      id: expired.id,
      attemptId: expired.attemptId,
      state: "unknown",
    },
    true,
  );
}

export async function claimDelivery(
  db: PrismaClient,
  input: z.output<typeof DeliveryClaimSchema>,
): Promise<DeliveryWork | null> {
  const scope = deliveryScope(input);
  await expireOne(db, scope);
  const attemptKey = signature([scope, input.workerId, input.requestId]);
  const existing = await db.supportDelivery.findUnique({
    where: { attemptKey },
    include: withBody,
  });
  if (existing !== null) return work(existing);
  try {
    return await db.$transaction(async (tx) => {
      const pending = await tx.supportDelivery.findFirst({
        where: { ...scope, state: "pending" },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true, caseNumber: true },
      });
      if (pending === null) return null;
      await lockCase(tx, pending.caseNumber);
      const updated = await tx.supportDelivery.updateMany({
        where: { id: pending.id, state: "pending" },
        data: {
          state: "sending",
          attemptId: crypto.randomUUID(),
          attemptKey,
          claimedAt: new Date(),
        },
      });
      if (updated.count === 0) {
        const rebound = await tx.supportDelivery.findUnique({
          where: { attemptKey },
          include: withBody,
        });
        return rebound === null ? null : work(rebound);
      }
      return work(
        await tx.supportDelivery.findUniqueOrThrow({
          where: { id: pending.id },
          include: withBody,
        }),
      );
    });
  } catch (error) {
    if (uniqueCollision(error)) {
      const replay = await db.supportDelivery.findUnique({
        where: { attemptKey },
        include: withBody,
      });
      if (replay !== null) return work(replay);
    }
    throw error;
  }
}

export async function checkDelivery(
  db: PrismaClient,
  input: z.output<typeof DeliveryCheckSchema>,
): Promise<ScoutReplyDeliveryPermission> {
  // Read the mute and lease in one snapshot, leaving time for the bounded send.
  const minimumClaimTime = new Date(Date.now() - claimTimeoutMs + 30_000);
  const [current] = await db.$queryRaw<{ muted: boolean | null }[]>`
    SELECT policy."muted" FROM "support_deliveries" AS delivery
    LEFT JOIN "scout_sender_policy" AS policy USING ("environment", "requester_id")
    WHERE (delivery."product", delivery."environment", delivery."channel")
      = (${input.product}, ${input.environment}, ${input.channel})
      AND delivery."id" = ${input.id}::uuid
      AND delivery."attempt_id" = ${input.attemptId}::uuid
      AND delivery."state" = 'sending'
      AND delivery."claimed_at" > ${minimumClaimTime}`;
  if (current === undefined) return "stale";
  return current.muted === true ? "muted" : "ready";
}

async function settleDelivery(
  db: PrismaClient,
  input: z.output<typeof DeliveryUpdateSchema>,
  expiring = false,
): Promise<WriteReceipt | null> {
  return db.$transaction(async (tx) => {
    const where = {
      ...deliveryScope(input),
      id: input.id,
      attemptId: input.attemptId,
    };
    const target = await tx.supportDelivery.findFirst({
      where,
      select: { caseNumber: true },
    });
    if (target === null) return null;
    await lockCase(tx, target.caseNumber);
    const current = await tx.supportDelivery.findFirst({
      where,
      include: { supportCase: true },
    });
    if (current === null) return null;
    if (
      current.state === input.state &&
      current.externalReceipt === (input.externalReceipt ?? null)
    ) {
      return {
        id: caseId(current.caseNumber),
        revision: current.supportCase.revision,
      };
    }
    if (current.state !== "sending") {
      if (expiring) return null;
      throw new SupportStoreError(
        "CONFLICT",
        "That delivery attempt has already settled",
      );
    }
    await tx.supportDelivery.update({
      where: { id: current.id },
      data: {
        state: input.state,
        externalReceipt: input.externalReceipt ?? null,
      },
    });
    const problem = input.state !== "delivered";
    const changed = await tx.supportCase.update({
      where: { number: current.caseNumber },
      data: {
        revision: { increment: 1 },
        deliveryProblem: problem,
        ...(problem && current.supportCase.state !== "resolved"
          ? { state: "needs-reply" }
          : {}),
      },
    });
    return recordEvent(tx, {
      number: changed.number,
      revision: changed.revision,
      type: "delivery-updated",
      actor: `adapter:${input.channel}`,
    });
  });
}

export async function updateDelivery(
  db: PrismaClient,
  input: z.output<typeof DeliveryUpdateSchema>,
): Promise<WriteReceipt> {
  const receipt = await settleDelivery(db, input);
  if (receipt === null)
    throw new SupportStoreError("NOT_FOUND", "No such delivery attempt");
  return receipt;
}
