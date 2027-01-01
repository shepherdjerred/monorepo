import { createHash } from "node:crypto";
import { canonicalJson } from "@shepherdjerred/ops-model/encoding/canonical-json.ts";
import { Prisma, type PrismaClient } from "#prisma/client.ts";
import {
  caseId,
  caseNumber,
  type CaseEventType,
  type Principal,
  type WriteReceipt,
} from "@shepherdjerred/ops-model/support/contract.ts";
import { caseScope } from "./case-records.ts";

type FailureCode =
  | "NOT_FOUND"
  | "CONFLICT"
  | "FORBIDDEN"
  | "BAD_REQUEST"
  | "SERVICE_UNAVAILABLE"
  | "TOO_MANY_REQUESTS";

export class SupportStoreError extends Error {
  constructor(
    readonly code: FailureCode,
    message: string,
  ) {
    super(message);
    this.name = "SupportStoreError";
  }
}

export function requireOperator(actor: Principal): void {
  if (actor.role !== "operator") {
    throw new SupportStoreError(
      "FORBIDDEN",
      "An operator must perform this action",
    );
  }
}

export function uniqueCollision(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002"
  );
}

/** Stable across the adapter's JSON property order, including product context. */
export function signature(input: unknown): string {
  return createHash("sha256").update(canonicalJson(input)).digest("hex");
}

type ReceiptRow = { caseNumber: number; revision: number; signature: string };

function knownReceipt(
  row: ReceiptRow,
  expectedSignature: string,
): WriteReceipt {
  if (row.signature !== expectedSignature) {
    throw new SupportStoreError(
      "CONFLICT",
      "That request ID belongs to a different change",
    );
  }
  return { id: caseId(row.caseNumber), revision: row.revision };
}

export async function replayWrite(
  db: PrismaClient,
  actor: Principal,
  type: CaseEventType,
  input: { requestId: string },
): Promise<WriteReceipt | undefined> {
  const receipt = await db.supportWriteReceipt.findUnique({
    where: {
      actor_requestId: {
        actor: `${actor.role}:${actor.id}`,
        requestId: input.requestId,
      },
    },
  });
  return receipt === null
    ? undefined
    : knownReceipt(receipt, signature([type, input]));
}

export async function once(
  db: PrismaClient,
  {
    actor,
    type,
    input,
  }: { actor: Principal; type: CaseEventType; input: { requestId: string } },
  change: (
    tx: Prisma.TransactionClient,
    actorKey: string,
  ) => Promise<WriteReceipt>,
): Promise<WriteReceipt> {
  const actorKey = `${actor.role}:${actor.id}`;
  const expectedSignature = signature([type, input]);
  const where = {
    actor_requestId: { actor: actorKey, requestId: input.requestId },
  };
  const existing = await db.supportWriteReceipt.findUnique({ where });
  if (existing !== null) return knownReceipt(existing, expectedSignature);
  try {
    return await db.$transaction(async (tx) => {
      const receipt = await change(tx, actorKey);
      await tx.supportWriteReceipt.create({
        data: {
          actor: actorKey,
          requestId: input.requestId,
          signature: expectedSignature,
          caseNumber: caseNumber(receipt.id),
          revision: receipt.revision,
        },
      });
      return receipt;
    });
  } catch (error) {
    if (
      uniqueCollision(error) ||
      (error instanceof SupportStoreError && error.code === "CONFLICT")
    ) {
      const replay = await db.supportWriteReceipt.findUnique({ where });
      if (replay !== null) return knownReceipt(replay, expectedSignature);
    }
    throw error;
  }
}

/** Every visible case transition owns a revision and its event in the same transaction. */
export async function recordEvent(
  tx: Prisma.TransactionClient,
  {
    number,
    revision,
    type,
    actor,
  }: { number: number; revision: number; type: CaseEventType; actor: string },
): Promise<WriteReceipt> {
  await tx.supportEvent.create({
    data: { caseNumber: number, revision, type, actor },
  });
  return { id: caseId(number), revision };
}

export async function writeCase(
  db: PrismaClient,
  {
    actor,
    type,
    input,
  }: {
    actor: Principal;
    type: CaseEventType;
    input: { id: string; requestId: string; expectedRevision: number };
  },
  change: (
    tx: Prisma.TransactionClient,
    row: Prisma.SupportCaseGetPayload<object>,
    revision: number,
  ) => Promise<void>,
): Promise<WriteReceipt> {
  const number = caseNumber(input.id);
  const scope = { ...caseScope(actor), number };
  // Check the product grant even when the write receipt already exists.
  if ((await db.supportCase.count({ where: scope })) === 0) {
    throw new SupportStoreError("NOT_FOUND", "No such case");
  }
  return once(db, { actor, type, input }, async (tx, actorKey) => {
    const locked = await tx.supportCase.updateMany({
      where: { ...scope, revision: input.expectedRevision },
      data: { revision: { increment: 1 } },
    });
    if (locked.count === 0)
      throw new SupportStoreError(
        "CONFLICT",
        "The case changed. Refresh before trying again",
      );
    const row = await tx.supportCase.findUniqueOrThrow({ where: { number } });
    await change(tx, row, row.revision);
    return recordEvent(tx, {
      number,
      revision: row.revision,
      type,
      actor: actorKey,
    });
  });
}

export async function lockCase(
  tx: Prisma.TransactionClient,
  number: number,
): Promise<void> {
  await tx.$queryRaw`SELECT number FROM support_cases WHERE number = ${number} FOR UPDATE`;
}

/** The caller owns the case row lock. The attachment trigger queues object removal. */
export async function deleteLockedCase(
  tx: Prisma.TransactionClient,
  number: number,
): Promise<void> {
  const sending = await tx.supportDelivery.count({
    where: { caseNumber: number, state: "sending" },
  });
  if (sending > 0) {
    throw new SupportStoreError(
      "CONFLICT",
      "A reply is being delivered. Wait for its delivery outcome",
    );
  }
  await tx.supportSourceEvent.updateMany({
    where: { caseNumber: number },
    data: { signature: null },
  });
  await tx.supportCase.delete({ where: { number } });
}

export function lockScope(tx: Prisma.TransactionClient, scope: string) {
  return tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${scope}, 0))`;
}
