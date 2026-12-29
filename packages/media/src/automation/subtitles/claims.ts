import { z } from "zod";
import { Prisma } from "#generated/prisma/client.ts";
import type { SubtitleTarget } from "#domain/subtitle-quality.ts";

const NON_QUOTA_SUBTITLE_PROVIDERS = ["subf2m", "zimuku", "assrt"];

const CLOSED_ASSET_REASONS = [
  "asset_superseded",
  "asset_missing",
  "asset_quarantined",
  "asset_purged",
  "subtitle_replacement_requested",
];

/** A changed authority digest cannot settle a download. The planner checks the
 * exact target. At the final quota boundary a candidate is also
 * protected across targets and concurrent operation IDs. */
export async function hasUnresolvedSubtitleClaim(
  tx: Prisma.TransactionClient,
  assetId: string,
  match:
    | { target: SubtitleTarget }
    | { providerId: string; candidateId: string },
) {
  const criteria =
    "target" in match
      ? Prisma.sql`o.payload ->> 'language' = ${match.target.language}
        AND o.payload ->> 'forced' IS NOT DISTINCT FROM ${match.target.forced?.toString() ?? null}::text
        AND COALESCE(o.payload ->> 'hearingImpaired', 'any') = ${match.target.hearingImpaired ?? "any"}`
      : Prisma.sql`o.result #>> '{subtitleDownload,providerId}' = ${match.providerId}
        AND o.result #>> '{subtitleDownload,candidateId}' = ${match.candidateId}`;
  const prior = await tx.$queryRaw<{ id: string }[]>`
    SELECT o.id FROM "Operation" o
    WHERE o."targetId" = ${assetId}
      AND o.kind = 'acquire_subtitles'
      AND o.result ? 'subtitleDownload'
      AND NOT (COALESCE(o.result #>> '{subtitleDownload,providerId}', 'opensubtitles') = ANY(${NON_QUOTA_SUBTITLE_PROVIDERS}::text[]))
      AND COALESCE((o.result ->> 'clearedByReplacement')::boolean, false) = false
      AND NOT (COALESCE(o.result ->> 'reason', '') = ANY(${CLOSED_ASSET_REASONS}::text[]))
      AND ${criteria}
      AND NOT EXISTS (
        SELECT 1 FROM "SubtitleAsset" s
        WHERE s."assetId" = o."targetId"
          AND s."qualityStatus" IN ('accepted', 'rejected')
          AND s."matchingEvidence" ->> 'operationId' = o.id
          AND (
            o.result #>> '{subtitleDownload,providerId}' IS NULL
            OR s."providerId" = o.result #>> '{subtitleDownload,providerId}'
          )
          AND (
            o.result #>> '{subtitleDownload,candidateId}' IS NULL
            OR s."matchingEvidence" ->> 'candidateId' = o.result #>> '{subtitleDownload,candidateId}'
            OR (
              s."qualityStatus" = 'accepted'
              AND s."matchingEvidence" ->> 'candidateId' IS NULL
            )
          )
          AND (
            o.result #>> '{subtitleDownload,eventId}' IS NULL
            OR s."matchingEvidence" ->> 'claimEventId' IS NULL
            OR s."matchingEvidence" ->> 'claimEventId' = o.result #>> '{subtitleDownload,eventId}'
          )
      )
    LIMIT 1`;
  return prior.length > 0;
}

/** Close open or wedged subtitle operations when their video asset is no longer current. */
export async function closeAssetSubtitleOperations(
  tx: Prisma.TransactionClient,
  assetId: string,
  reason: string,
): Promise<number> {
  const closed = await tx.$queryRaw<{ id: string }[]>`
    UPDATE "Operation"
    SET status = 'completed'::"OperationStatus",
        result = COALESCE(result, '{}'::jsonb) || ${JSON.stringify({ reason })}::jsonb,
        "updatedAt" = NOW()
    WHERE "targetId" = ${assetId}
      AND kind IN ('acquire_subtitles', 'install_subtitle')
      AND status <> 'completed'::"OperationStatus"
    RETURNING id`;
  if (closed.length > 0) {
    await tx.outboxCommand.updateMany({
      where: {
        operationId: { in: closed.map((row) => row.id) },
        dispatchedAt: null,
      },
      data: { dispatchedAt: new Date() },
    });
  }
  return closed.length;
}

/** Clear prior wedged reconciling subtitle operations on the same asset and language before manual replacement. */
export async function clearWedgedSubtitleOperations(
  tx: Prisma.TransactionClient,
  assetId: string,
  language: string,
): Promise<number> {
  return tx.$executeRaw`
    UPDATE "Operation" o
    SET status = 'completed'::"OperationStatus",
        result = COALESCE(o.result, '{}'::jsonb) || '{"reason":"subtitle_replacement_requested","clearedByReplacement":true}'::jsonb,
        "updatedAt" = NOW()
    WHERE o."targetId" = ${assetId}
      AND o.status = 'reconciling'::"OperationStatus"
      AND (
        (o.kind = 'acquire_subtitles' AND o.payload ->> 'language' = ${language})
        OR (
          o.kind = 'install_subtitle'
          AND EXISTS (
            SELECT 1 FROM "SubtitleAsset" s
            WHERE s.id = o.payload ->> 'subtitleId' AND s.language = ${language}
          )
        )
      )`;
}

/** Read the current claimed candidate identity from an operation's download journal. */
export async function claimedSubtitleDownload(
  tx: Pick<Prisma.TransactionClient, "operation">,
  operationId: string,
  providerId: string,
): Promise<{ candidateId: string; claimEventId?: string } | undefined> {
  const operation = await tx.operation.findUnique({
    where: { id: operationId },
    select: { result: true },
  });
  const claimed = z
    .object({
      subtitleDownload: z.object({
        eventId: z.string().min(1).optional(),
        providerId: z.string().min(1),
        candidateId: z.string().min(1),
      }),
    })
    .safeParse(operation?.result);
  if (
    !claimed.success ||
    claimed.data.subtitleDownload.providerId !== providerId
  )
    return undefined;
  return {
    candidateId: claimed.data.subtitleDownload.candidateId,
    ...(claimed.data.subtitleDownload.eventId === undefined
      ? {}
      : { claimEventId: claimed.data.subtitleDownload.eventId }),
  };
}

function claimSettledByEvidence(
  claim: { candidateId?: string; eventId?: string },
  matchingEvidence: unknown,
): boolean {
  const evidence = z
    .object({
      candidateId: z.string().min(1).optional(),
      claimEventId: z.string().min(1).optional(),
    })
    .safeParse(matchingEvidence);
  if (!evidence.success) return false;
  if (
    claim.candidateId !== undefined &&
    evidence.data.candidateId !== claim.candidateId
  )
    return false;
  return (
    claim.eventId === undefined ||
    evidence.data.claimEventId === undefined ||
    evidence.data.claimEventId === claim.eventId
  );
}

/** Whether an operation carries an unsettled quota-consuming download claim. */
export async function hasUnsettledQuotaClaim(
  tx: Pick<Prisma.TransactionClient, "subtitleAsset">,
  operation: { id: string; targetId: string | null; result: unknown },
  language?: string,
): Promise<boolean> {
  const outer = z
    .object({
      clearedByReplacement: z.boolean().optional(),
      subtitleDownload: z.unknown(),
    })
    .safeParse(operation.result);
  if (
    !outer.success ||
    outer.data.subtitleDownload === undefined ||
    outer.data.clearedByReplacement === true
  )
    return false;
  const parsed = z
    .object({
      eventId: z.string().min(1).optional(),
      providerId: z.string().min(1).optional(),
      candidateId: z.string().min(1).optional(),
    })
    .safeParse(outer.data.subtitleDownload);
  if (!parsed.success) return true;
  const { eventId, providerId, candidateId } = parsed.data;
  if (
    providerId !== undefined &&
    NON_QUOTA_SUBTITLE_PROVIDERS.includes(providerId)
  )
    return false;
  if (operation.targetId === null) return true;
  const settled = await tx.subtitleAsset.findMany({
    where: {
      assetId: operation.targetId,
      ...(language === undefined ? {} : { language }),
      qualityStatus: "rejected",
      ...(providerId === undefined ? {} : { providerId }),
      matchingEvidence: {
        path: ["operationId"],
        equals: operation.id,
      },
    },
    select: { matchingEvidence: true },
  });
  return !settled.some((row) =>
    claimSettledByEvidence(
      {
        ...(candidateId === undefined ? {} : { candidateId }),
        ...(eventId === undefined ? {} : { eventId }),
      },
      row.matchingEvidence,
    ),
  );
}
