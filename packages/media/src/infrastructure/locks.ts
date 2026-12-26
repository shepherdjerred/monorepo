import { setTimeout as delay } from "node:timers/promises";
import { Prisma } from "#generated/prisma/client.ts";
import { z } from "zod";
import type { Database } from "./database.ts";

const WriteConflictSchema = z.object({
  driverAdapterError: z.object({
    cause: z.object({ kind: z.literal("TransactionWriteConflict") }),
  }),
});

export function isRetryableTransaction(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    (error.code === "P2034" ||
      error.code === "P2002" ||
      (error.code === "P2010" &&
        WriteConflictSchema.safeParse(error.meta).success))
  );
}

const CONFLICT_ATTEMPTS = 6;
const FIRST_CONFLICT_WAIT_MS = 50;

/**
 * Runs a transaction again when another one changed the same rows first. The
 * wait doubles each time and is random, so two sweeps over the same titles
 * drift apart instead of colliding on every attempt.
 */
export async function retryConflicts<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      if (attempt === CONFLICT_ATTEMPTS || !isRetryableTransaction(error))
        throw error;
      const longest = FIRST_CONFLICT_WAIT_MS * 2 ** (attempt - 1);
      await delay(longest * (0.5 + Math.random() / 2));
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
