import type { ExtendedPrismaClient } from "#src/database/index.ts";
import { createLogger } from "#src/logger.ts";
import { deleteExploreAttachmentObject } from "./storage.ts";

const logger = createLogger("explore-attachment-deletion");
const BATCH_SIZE = 25;
const MINUTE_MS = 60_000;
const LEGACY_CLAIM_TTL_MS = 5 * MINUTE_MS;

/**
 * Older processes can still enqueue into the shared Support outbox during
 * rollout. Copy pending work and acknowledge the old row atomically. Locks
 * prevent either worker from taking a row while its ownership changes.
 */
async function transferLegacyDeletions(
  db: ExtendedPrismaClient,
  now: Date,
): Promise<void> {
  await db.$transaction(async (tx) => {
    const staleBefore = new Date(now.getTime() - LEGACY_CLAIM_TTL_MS);
    const jobs = await tx.$queryRaw<
      { id: string; objectKey: string; createdAt: Date }[]
    >`
      SELECT job."id", job."objectKey", job."createdAt"
      FROM "SupportJob" AS job
      WHERE scout_is_explore_delete_job(job)
        AND (
          job."status" IN ('QUEUED', 'FAILED')
          OR (job."status" = 'SENDING' AND job."updatedAt" < ${staleBefore})
        )
      ORDER BY job."createdAt", job."id"
      LIMIT ${BATCH_SIZE}
      FOR UPDATE OF job SKIP LOCKED`;
    if (jobs.length === 0) return;
    await tx.exploreAttachmentDeletion.createMany({
      data: jobs.map(({ objectKey, createdAt }) => ({
        objectKey,
        createdAt,
        nextAttemptAt: now,
      })),
      skipDuplicates: true,
    });
    await tx.supportJob.updateMany({
      where: { id: { in: jobs.map(({ id }) => id) } },
      data: { status: "SKIPPED", errorCode: "explore-outbox-transfer" },
    });
  });
}

export async function drainExploreAttachmentDeletions(
  db: ExtendedPrismaClient,
  signal: AbortSignal,
  now: Date = new Date(),
): Promise<void> {
  signal.throwIfAborted();
  await transferLegacyDeletions(db, now);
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
