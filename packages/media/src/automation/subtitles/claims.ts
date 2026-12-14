import { Prisma } from "#generated/prisma/client.ts";
import type { SubtitleTarget } from "#domain/subtitle-quality.ts";

/** A changed authority digest cannot settle a download. The planner checks the
 * exact target in this epoch. At the final quota boundary a candidate is also
 * protected across targets, epochs and concurrent operation IDs. */
export async function hasUnresolvedSubtitleClaim(
  tx: Prisma.TransactionClient,
  assetId: string,
  match:
    | { target: SubtitleTarget; epoch: number }
    | { providerId: string; candidateId: string },
) {
  const criteria =
    "target" in match
      ? Prisma.sql`o.payload ->> 'recoveryEpoch' = ${String(match.epoch)}
        AND o.payload ->> 'language' = ${match.target.language}
        AND o.payload ->> 'forced' IS NOT DISTINCT FROM ${match.target.forced?.toString() ?? null}::text
        AND COALESCE(o.payload ->> 'hearingImpaired', 'any') = ${match.target.hearingImpaired ?? "any"}`
      : Prisma.sql`o.result #>> '{subtitleDownload,providerId}' = ${match.providerId}
        AND o.result #>> '{subtitleDownload,candidateId}' = ${match.candidateId}`;
  const prior = await tx.$queryRaw<{ id: string }[]>`
    SELECT o.id FROM "Operation" o
    WHERE o."targetId" = ${assetId}
      AND o.kind IN ('acquire_subtitles', 'acquire_movie_subtitles_v4')
      AND o.result ? 'subtitleDownload'
      AND ${criteria}
      AND NOT EXISTS (
        SELECT 1 FROM "SubtitleAsset" s
        WHERE s."assetId" = o."targetId" AND s."qualityStatus" IN ('accepted', 'rejected')
          AND s."matchingEvidence" ->> 'operationId' = o.id
      )
    LIMIT 1`;
  return prior.length > 0;
}
