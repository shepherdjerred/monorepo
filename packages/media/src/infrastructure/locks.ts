import { setTimeout as delay } from "node:timers/promises";
import { Prisma } from "#generated/prisma/client.ts";
import { z } from "zod";
import type { Database } from "./database.ts";

const RetryableSqlStateSchema = z.enum(["40001", "40P01"]);
const RetryableDriverKindSchema = z.enum([
  "TransactionWriteConflict",
  "DeadlockDetected",
  "TransactionDeadlock",
]);

const RetryableRawMetaSchema = z.union([
  z.object({ code: RetryableSqlStateSchema }),
  z.object({
    driverAdapterError: z.object({
      cause: z.union([
        z.object({ kind: RetryableDriverKindSchema }),
        z.object({ originalCode: RetryableSqlStateSchema }),
        z.object({ code: RetryableSqlStateSchema }),
      ]),
    }),
  }),
]);

export function isRetryableTransaction(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    (error.code === "P2034" ||
      error.code === "P2002" ||
      (error.code === "P2010" &&
        RetryableRawMetaSchema.safeParse(error.meta).success))
  );
}

export const CONFLICT_ATTEMPTS = 8;
export const FIRST_CONFLICT_WAIT_MS = 50;
export const MAX_CONFLICT_WAIT_MS = 2000;

export function conflictWaitMs(
  attempt: number,
  random: () => number = Math.random,
): number {
  const longest = Math.min(
    MAX_CONFLICT_WAIT_MS,
    FIRST_CONFLICT_WAIT_MS * 2 ** (attempt - 1),
  );
  return longest * (0.5 + random() / 2);
}

/**
 * Runs a transaction again when another one changed the same rows first. The
 * wait doubles up to MAX_CONFLICT_WAIT_MS and is random, so overlapping sweeps
 * over the same titles drift apart instead of colliding on every attempt.
 */
export async function retryConflicts<T>(
  run: () => Promise<T>,
  options: {
    sleep?: (ms: number) => Promise<void>;
    random?: () => number;
  } = {},
): Promise<T> {
  const sleep = options.sleep ?? ((ms: number) => delay(ms));
  const random = options.random ?? Math.random;
  for (let attempt = 1; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      if (attempt === CONFLICT_ATTEMPTS || !isRetryableTransaction(error))
        throw error;
      await sleep(conflictWaitMs(attempt, random));
    }
  }
}

/** Read-only views can race fresh authentication writes before their row locks.
 * Retry expected snapshot conflicts without changing isolation or transaction timeouts.
 */
export async function repeatableRead<T>(
  db: Database,
  read: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return retryConflicts(() =>
    db.$transaction(read, { isolationLevel: "RepeatableRead" }),
  );
}

export async function needsRestore(
  db: Prisma.TransactionClient,
  mediaId: string,
): Promise<boolean> {
  const decision = await db.retentionDecision.findFirst({
    where: {
      edition: "default",
      mediaId,
      state: { in: ["grace_period", "cancelled", "quarantined"] },
      manifest: { not: Prisma.DbNull },
    },
  });
  return decision !== null;
}
