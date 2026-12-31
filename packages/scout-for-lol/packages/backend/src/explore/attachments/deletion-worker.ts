import type { ExtendedPrismaClient } from "#src/database/index.ts";
import { createLogger } from "#src/logger.ts";
import { deleteExploreAttachmentObject } from "./storage.ts";

const logger = createLogger("explore-attachment-deletion");
const BATCH_SIZE = 25;
const MINUTE_MS = 60_000;

export async function drainExploreAttachmentDeletions(
  db: ExtendedPrismaClient,
  signal: AbortSignal,
  now: Date = new Date(),
): Promise<void> {
  signal.throwIfAborted();
  await db.$transaction(async (tx) => {
    await tx.$executeRaw`SET LOCAL statement_timeout = '5s'`;
    await tx.$executeRaw`SELECT scout_transfer_explore_attachment_deletions(${now}::timestamptz, ${BATCH_SIZE}::integer)`;
  });
  const due = await db.exploreAttachmentDeletion.findMany({
    where: { nextAttemptAt: { lte: now } },
    orderBy: [{ nextAttemptAt: "asc" }, { objectKey: "asc" }],
    take: BATCH_SIZE,
    select: { objectKey: true },
  });
  for (const { objectKey } of due) {
    signal.throwIfAborted();
    await db.$transaction(
      async (tx) => {
        const [job] = await tx.$queryRaw<{ attempts: bigint }[]>`
        SELECT "attempts" FROM "ExploreAttachmentDeletion"
        WHERE "objectKey" = ${objectKey} AND "nextAttemptAt" <= ${now}
        FOR UPDATE SKIP LOCKED`;
        if (job === undefined) return;
        try {
          await deleteExploreAttachmentObject(objectKey, signal);
        } catch {
          signal.throwIfAborted();
          const delay =
            Math.min(60, 2 ** Math.min(Number(job.attempts), 6)) * MINUTE_MS;
          await tx.exploreAttachmentDeletion.update({
            where: { objectKey },
            data: {
              attempts: { increment: 1n },
              nextAttemptAt: new Date(Date.now() + delay),
            },
          });
          logger.warn("Explore attachment deletion deferred");
          return;
        }
        // Repeating the same S3 deletion is safe if commit fails after success.
        await tx.exploreAttachmentDeletion.delete({ where: { objectKey } });
      },
      { timeout: 25_000 },
    );
  }
}
