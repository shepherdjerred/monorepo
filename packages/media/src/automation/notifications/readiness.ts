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
 * downloading; subtitles_ready delivers separately once sidecars install.
 * Proven Plex publication is sufficient for `media_available` even when probe
 * metadata is still `"unverified"`. */
export function playbackReadyForNotification(
  kind: string,
  playback: Awaited<ReturnType<typeof managedRequestPlayback>>,
): boolean {
  if (playback === null || playback.ready) return true;
  if (kind === "media_available" && playback.status === "unverified")
    return true;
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
    coverage.asset.plexPublishedAt === null ||
    coverage.asset.version !== item.assetVersion ||
    coverage.asset.checksum !== item.assetChecksum
  )
    return false;
  const playback = await managedRequestPlayback(tx, coverage.target.profile, {
    asset: coverage.asset,
    subtitleLanguages: item.subtitleLanguages ?? [],
    originalLanguage: originalLanguageForMedia(coverage.media),
  });
  if (!playbackReadyForNotification(kind, playback)) return false;
  return (
    kind !== "subtitles_ready" || subtitleCurrent(tx, item, coverage.asset)
  );
}

async function subtitleCurrent(
  tx: Prisma.TransactionClient,
  item: z.infer<typeof ItemSchema>,
  asset: SubtitleVideo,
) {
  const work = await currentSubtitleWork(tx, asset.id);
  if (!subtitleTargetsReady(work)) return false;
  const subtitle = await tx.subtitleAsset.findUnique({
    where: { id: item.subtitleId ?? "" },
  });
  return (
    subtitle !== null &&
    item.language !== undefined &&
    subtitleAccepted({
      subtitle,
      asset,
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
    eventKind: string;
    item: {
      language?: string | undefined;
      assetId?: string | undefined;
      assetVersion?: number | undefined;
    };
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
  return claim.subtitleLanguages;
}
