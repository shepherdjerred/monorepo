import { householdPlayback } from "#domain/quality-guide/language.ts";
import type { ReleaseAttributes } from "#shared/contract.ts";
import type { Prisma } from "#generated/prisma/client.ts";
import { effectiveRequestWhere } from "#infrastructure/request-claims.ts";
import type { embeddedStreamFacts } from "#shared/subtitles/stream-facts.ts";
import { FileGuardError } from "#automation/files/types.ts";
import { MeasuredContentRejection } from "#automation/files/content-rejection.ts";
import { stageEmbedded } from "#automation/files/embedded.ts";
import { captureEmbeddedStreamFacts } from "#automation/files/subtitle-lifecycle/embedded-facts.ts";

export async function stagePlaybackTracks(
  input: Parameters<typeof stageEmbedded>[0] & {
    checksum: string;
    measured: ReleaseAttributes;
    progressive: boolean | undefined;
    replacing: boolean;
    reject: (error: MeasuredContentRejection) => Promise<void>;
  },
) {
  const { assetId, probe, checksum, measured, progressive } = input;
  const embedded = await stageEmbedded({
    ...input,
    householdOriginal:
      progressive === true
        ? measured.resolvedEvidence?.release.originalLanguage
        : null,
  });
  const embeddedStreamFactsV2 = captureEmbeddedStreamFacts({
    assetId,
    checksum,
    probe,
    subtitles: embedded.subtitles,
  });
  if (progressive === true && input.replacing)
    await requireReplacementTracks(
      input.context.db,
      {
        measured,
        edition: input.movieScope?.edition ?? "default",
        streams: embeddedStreamFactsV2.streams,
        bitmapStreams: embeddedStreamFactsV2.bitmapStreams,
      },
      input.reject,
    );
  return { embedded, embeddedStreamFactsV2 };
}

type Tracks = {
  measured: ReleaseAttributes;
  streams: NonNullable<ReturnType<typeof embeddedStreamFacts>>["streams"];
  bitmapStreams?: NonNullable<
    ReturnType<typeof embeddedStreamFacts>
  >["bitmapStreams"];
};

/** A replacement must already carry its required tracks in the verified
 * video, even if a later job can improve the installed sidecars. */
export function replacementReady(
  input: Tracks,
  requests: readonly { subtitleLanguages: readonly string[] }[],
) {
  const full = new Set<string>([
    ...input.streams
      .filter((row) => row.forced === false)
      .map((row) => row.language),
    ...(input.bitmapStreams ?? [])
      .filter((row) => row.forced === false)
      .map((row) => row.language),
  ]);
  const playback = householdPlayback({
    originalLanguage:
      input.measured.resolvedEvidence?.release.originalLanguage ?? null,
    audioLanguages: input.measured.audioLanguages,
    fullEnglishSubtitles: full.has("en"),
  });
  return (
    (playback === "original" || playback === "dub") &&
    requests.every((request) =>
      request.subtitleLanguages.every((language) => full.has(language)),
    )
  );
}

export async function requireReplacementTracks(
  db: Prisma.TransactionClient,
  input: Tracks & { edition: string },
  reject?: (rejection: MeasuredContentRejection) => Promise<void>,
) {
  const { measured, edition } = input;
  const requests = await db.mediaRequest.findMany({
    where: {
      ...(edition === "default"
        ? effectiveRequestWhere
        : {
            edition,
            active: true,
            direct: true,
            excluded: false,
            interestState: "following",
          }),
      mediaId: { in: [...measured.mediaIds] },
    },
    select: { mediaId: true, subtitleLanguages: true },
  });
  if (replacementReady(input, requests)) return;
  const mediaId = requests[0]?.mediaId ?? measured.mediaIds[0];
  if (mediaId === undefined || reject === undefined)
    throw new FileGuardError("upgrade_required_tracks_missing");
  const target = await db.mediaIntent.findUniqueOrThrow({
    where: { mediaId_edition: { mediaId, edition } },
    select: { profile: { select: { id: true, version: true } } },
  });
  if (target.profile === null) throw new FileGuardError("profile_missing");
  const error = new MeasuredContentRejection({
    schemaVersion: 1,
    releaseId: measured.id,
    mediaId,
    profileId: target.profile.id,
    profileVersion: target.profile.version,
    reasons: ["resolved_replacement_tracks_missing"],
    measured: {
      quality: measured.quality,
      codec: measured.codec,
      audioLanguages: [...measured.audioLanguages],
      sizeBytes: measured.sizeBytes,
    },
  });
  await reject(error);
  throw error;
}
