import type { Prisma } from "#generated/prisma/client.ts";
import { z } from "zod";
import { managedRequestPlayback } from "#infrastructure/quality-guide/request-playback.ts";
import { originalLanguageForMedia } from "#domain/quality-guide/language.ts";
import { hasPendingSeriesPackPublicationV1 } from "#infrastructure/acquisition-identity/series-pack/publication/fence.ts";
import {
  subtitleAccepted,
  type SubtitleVideo,
} from "#domain/subtitle-quality.ts";
import {
  currentSubtitleWork,
  subtitleTargetsReady,
} from "#automation/subtitles/authority.ts";
import type { MovieChoiceAccess } from "#infrastructure/movie-editions/access.ts";
import type { MovieChoiceFreshness } from "#infrastructure/movie-editions/freshness.ts";
import { requestFulfillment } from "#automation/editions/fulfillment.ts";
import { effectiveRequestWhere } from "#infrastructure/request-claims.ts";

export const ItemSchema = z.object({
  mediaId: z.string(),
  generation: z.number().int(),
  assetId: z.string().optional(),
  assetVersion: z.number().int().optional(),
  assetChecksum: z.string().optional(),
  subtitleId: z.string().optional(),
  language: z.string().optional(),
  decisionId: z.string().optional(),
});

/** Video publication notifications fire before sidecar subtitles finish
 * downloading; subtitles_ready delivers separately once sidecars install. */
export function playbackReadyForNotification(
  kind: string,
  playback: Awaited<ReturnType<typeof managedRequestPlayback>>,
): boolean {
  if (playback === null || playback.ready) return true;
  return (
    kind !== "subtitles_ready" &&
    playback.status === "tracks_missing" &&
    playback.missing === "subtitles"
  );
}

export async function publishedItemCurrent(
  tx: Prisma.TransactionClient,
  kind: string,
  item: z.infer<typeof ItemSchema> & { subtitleLanguages?: readonly string[] },
  epoch: number,
): Promise<boolean> {
  if (
    await hasPendingSeriesPackPublicationV1(tx, {
      mediaIds: [item.mediaId],
    })
  )
    return false;
  if (
    item.assetId === undefined ||
    item.assetVersion === undefined ||
    item.assetChecksum === undefined
  )
    return false;
  const coverage = await tx.assetCoverage.findUnique({
    where: {
      assetId_mediaId: { assetId: item.assetId, mediaId: item.mediaId },
    },
    include: {
      asset: { include: { subtitles: true } },
      target: { select: { profile: { select: { rules: true } } } },
      media: { include: { parent: { include: { parent: true } } } },
    },
  });
  if (
    coverage?.current !== true ||
    coverage.edition !== "default" ||
    coverage.asset.edition !== "default" ||
    coverage.media.availability !== "available" ||
    coverage.asset.state !== "published" ||
    coverage.asset.ownershipEpoch !== epoch ||
    coverage.asset.plexPublishedAt === null ||
    coverage.asset.version !== item.assetVersion ||
    coverage.asset.checksum !== item.assetChecksum
  )
    return false;
  const playback = await managedRequestPlayback(tx, coverage.target.profile, {
    asset: coverage.asset,
    epoch,
    subtitleLanguages: item.subtitleLanguages ?? [],
    originalLanguage: originalLanguageForMedia(coverage.media),
  });
  if (!playbackReadyForNotification(kind, playback)) return false;
  return (
    kind !== "subtitles_ready" ||
    subtitleCurrent(tx, item, epoch, coverage.asset)
  );
}

async function subtitleCurrent(
  tx: Prisma.TransactionClient,
  item: z.infer<typeof ItemSchema>,
  epoch: number,
  asset: SubtitleVideo,
) {
  const work = await currentSubtitleWork(tx, asset.id, epoch);
  if (!subtitleTargetsReady(work, epoch)) return false;
  const subtitle = await tx.subtitleAsset.findUnique({
    where: { id: item.subtitleId ?? "" },
  });
  return (
    subtitle !== null &&
    item.language !== undefined &&
    subtitleAccepted({
      subtitle,
      asset,
      epoch,
      target: { language: item.language },
    })
  );
}

export function isReadiness(kind: string) {
  return ["media_available", "media_upgraded", "subtitles_ready"].includes(
    kind,
  );
}

export async function eligibleRequester(
  tx: Prisma.TransactionClient,
  input: {
    ownerOnly: boolean;
    userId: string;
    mediaId: string;
    mediaKind: string;
    eventKind: string;
    item: {
      language?: string | undefined;
      assetId?: string | undefined;
      assetVersion?: number | undefined;
    };
    movieAccess: MovieChoiceAccess | undefined;
    captureFreshness: ((guard: MovieChoiceFreshness) => void) | undefined;
  },
) {
  if (input.ownerOnly && !isReadiness(input.eventKind)) return [];
  const claim = await tx.mediaRequest.findFirst({
    where: {
      userId: input.userId,
      mediaId: input.mediaId,
      ...effectiveRequestWhere,
      edition: "default",
    },
  });
  if (
    claim === null ||
    (input.item.language !== undefined &&
      input.eventKind !== "subtitles_ready" &&
      !claim.subtitleLanguages.includes(input.item.language))
  )
    return null;
  if (!isReadiness(input.eventKind)) return claim.subtitleLanguages;
  const fulfillment = await requestFulfillment(tx, {
    kind: input.mediaKind,
    requestId: claim.id,
    currentAsset:
      input.item.assetId === undefined || input.item.assetVersion === undefined
        ? null
        : {
            assetId: input.item.assetId,
            assetVersion: input.item.assetVersion,
          },
    access: input.movieAccess,
    ...(input.captureFreshness === undefined
      ? {}
      : { captureFreshness: input.captureFreshness }),
  });
  return fulfillment.status === "not_applicable" ||
    fulfillment.status === "fulfilled"
    ? claim.subtitleLanguages
    : null;
}
