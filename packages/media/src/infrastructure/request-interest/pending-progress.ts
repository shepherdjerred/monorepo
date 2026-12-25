import { Prisma } from "#generated/prisma/client.ts";
import { playbackCollectionGap } from "#domain/household/playback.ts";

type Checkpoint = {
  collectionStartedAt: Date | null;
  observedAt: Date | null;
  rejectedAt: Date | null;
  resumedAt: Date | null;
};

/** Shares the collector's existing server lock. Collector never takes scope locks.
 * The checkpoint row additionally rejects an older Serializable snapshot after a
 * concurrent collection. Holding these through effect authorization linearizes
 * authorization before or after publication of the complete collected sample. */
export async function lockInterestPlayback(
  tx: Prisma.TransactionClient,
  requestIds: string[],
) {
  if (requestIds.length === 0) return true;
  return (await lockPlaybackCheckpoints(tx, requestIds)) !== null;
}

/** Null when any requester's server has no started and observed collector. */
async function lockPlaybackCheckpoints(
  tx: Prisma.TransactionClient,
  requestIds: string[],
): Promise<Checkpoint[] | null> {
  const servers = await tx.plexIdentityMapping.findMany({
    where: { user: { requests: { some: { id: { in: requestIds } } } } },
    distinct: ["serverMachineId"],
    select: { serverMachineId: true },
    orderBy: { serverMachineId: "asc" },
  });
  if (servers.length === 0) return null;
  const locked: Checkpoint[] = [];
  for (const { serverMachineId } of servers) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtext(${`media-playback:${serverMachineId}`}))`;
    const checkpoints = await tx.$queryRaw<
      Checkpoint[]
    >`SELECT "collectionStartedAt", "observedAt", "rejectedAt", "resumedAt" FROM "PlaybackCollector" WHERE "serverMachineId"=${serverMachineId} FOR SHARE`;
    // An absent row cannot detect a collector inserted after this transaction's
    // Serializable snapshot. Unknown initial handoff must remain protected.
    const checkpoint = checkpoints[0];
    if (
      checkpoint?.collectionStartedAt == null ||
      checkpoint.observedAt === null
    )
      return null;
    locked.push(checkpoint);
  }
  return locked;
}

/** This requester may have watched without a record, so missing progress is not
 * lost interest. The same check holds removal. */
export async function interestPlaybackIncomplete(
  tx: Prisma.TransactionClient,
  requestId: string,
  now: Date,
) {
  const checkpoints = await lockPlaybackCheckpoints(tx, [requestId]);
  return (
    checkpoints?.some(
      (checkpoint) => playbackCollectionGap(checkpoint, now) !== null,
    ) === true
  );
}

/** Conservative pending-work protection, never authority to revive a claim.
 * One EXISTS over native claims/coverage; full binding verification belongs to
 * the one-request renewal page. Stopped sessions retain their genuine progress.
 * Without a recent complete collection, no recorded progress proves nothing. */
export async function pendingInterestReason(
  tx: Prisma.TransactionClient,
  requestIds: string[],
  now: Date,
): Promise<
  "requester_playback_renewal_pending" | "playback_collection_incomplete" | null
> {
  if (requestIds.length === 0) return null;
  const checkpoints = await lockPlaybackCheckpoints(tx, requestIds);
  if (checkpoints === null) return "requester_playback_renewal_pending";
  const rows = await tx.$queryRaw<{ pending: boolean }[]>(Prisma.sql`
    SELECT EXISTS (
      SELECT 1 FROM "MediaRequest" r
      JOIN "PlexIdentityMapping" m ON m."userId"=r."userId"
      JOIN "PlaybackSession" s ON s."userId"=r."userId"
        AND s."serverMachineId"=m."serverMachineId" AND s."serverAccountId"=m."serverAccountId"
      JOIN "PlexBinding" c ON c."serverMachineId"=s."serverMachineId" AND c."ratingKey"=s."ratingKey"
      WHERE r.id IN (${Prisma.join(requestIds)}) AND r.active AND r.direct AND NOT r.excluded
        AND r."keepingPolicy"='temporary' AND r."interestState"='expired' AND r."interestReleaseReason"='lost_interest'
        AND s.source='plex' AND s."meaningfulProgressAt" <= ${now}
        AND s."meaningfulProgressAt" > r."interestReleasedAt"
        AND s."meaningfulProgressAt" > r."interestRenewedAt"
        AND (r."lastMeaningfulProgressAt" IS NULL OR s."meaningfulProgressAt" > r."lastMeaningfulProgressAt")
        AND c."sectionKey"=ANY(m."permittedSectionIds")
        AND (c."mediaId"=r."mediaId" OR EXISTS (
          SELECT 1 FROM "RequestCoverage" rc JOIN "MediaRequest" leaf ON leaf.id=rc."requestId"
          WHERE rc."rootRequestId"=r.id AND rc."mediaId"=c."mediaId" AND rc.edition=r.edition AND rc.active
            AND leaf.active AND NOT leaf.excluded AND leaf."userId"=r."userId"
        ))
    ) AS pending`);
  const result = rows[0];
  if (
    result === undefined ||
    rows.length !== 1 ||
    typeof result.pending !== "boolean"
  )
    throw new Error("Pending playback query returned an invalid result");
  if (result.pending) return "requester_playback_renewal_pending";
  return checkpoints.every(
    (checkpoint) => playbackCollectionGap(checkpoint, now) === null,
  )
    ? null
    : "playback_collection_incomplete";
}
