import type { ExtendedPrismaClient } from "#src/database/index.ts";

/** Unsent uploads older than this were abandoned in the composer. */
const UNSENT_TTL_MS = 24 * 60 * 60_000;
const SWEEP_BATCH = 50;

/** Queue the objects of uploads nobody sent. Run before draining Explore deletions. */
export async function collectUnsentExploreAttachments(
  db: ExtendedPrismaClient,
  now: Date = new Date(),
): Promise<number> {
  const cutoff = new Date(now.getTime() - UNSENT_TTL_MS);
  return await db.$transaction(async (tx) => {
    // Locked before anything is queued: a question claiming one of these
    // waits, then finds it gone and asks for the image again, instead of the
    // sweep deleting an image a question has just taken.
    const stale = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "ExploreAttachment"
      WHERE "questionId" IS NULL AND "createdAt" < ${cutoff}
        AND "heldUntil" < ${now}
      ORDER BY "createdAt"
      LIMIT ${SWEEP_BATCH}
      FOR UPDATE SKIP LOCKED`;
    // Upload ledger rows only matter for the hourly limit.
    await tx.exploreAttachmentUpload.deleteMany({
      where: { createdAt: { lt: cutoff } },
    });
    if (stale.length === 0) return 0;
    const { count } = await tx.exploreAttachment.deleteMany({
      where: { id: { in: stale.map(({ id }) => id) }, questionId: null },
    });
    return count;
  });
}
