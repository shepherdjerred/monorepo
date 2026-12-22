import type { ReleaseAttributes } from "#shared/contract.ts";
import type { FileContext } from "./types.ts";
import { QualityRulesSchema } from "#shared/api.ts";
import { collectResolvedEvidence } from "#automation/resolved-evidence/runtime-evidence.ts";
import { originalLanguageForMedia } from "#domain/quality-guide/language.ts";
import {
  cameraSource,
  qualityDefinitions,
} from "#domain/quality-guide/fallback-qualities.ts";
import type { ResolvedProfile } from "#domain/resolved-contract.ts";
import type { ResolvedEvidence } from "#domain/resolved-evidence.ts";
import {
  prepareFileResolvedEvidenceV1,
  type SeriesPackMeasurementV1,
} from "./series-pack/measurement.ts";

/** Run bounded external matching before any final PG lock or filesystem mutation. */
export async function measureResolvedEvidence(input: {
  context: FileContext;
  measured: ReleaseAttributes;
  filename: string;
  seriesPack?: SeriesPackMeasurementV1;
}): Promise<void> {
  const { context, measured, filename } = input;
  const intents = await context.db.mediaIntent.findMany({
    where: { mediaId: { in: [...measured.mediaIds] }, edition: "default" },
    include: {
      profile: true,
      media: { include: { parent: { include: { parent: true } } } },
    },
  });
  for (const intent of intents) {
    if (intent.profile === null) continue;
    const profile = QualityRulesSchema.parse(intent.profile.rules).resolved;
    if (profile === undefined) continue;
    const evidenceInput = {
      id: measured.id,
      title: measured.title,
      filename,
      identityConfirmed: measured.identityConfidence === "exact",
      sizeBytes: measured.sizeBytes,
      runtimeMinutes: intents.every(
        (item) => item.media.runtimeMinutes !== null,
      )
        ? intents.reduce(
            (sum, item) => sum + (item.media.runtimeMinutes ?? 0),
            0,
          )
        : null,
      originalLanguage: originalLanguageForMedia(intent.media),
      audioLanguages:
        measured.audioLanguages.length === 0
          ? null
          : [...measured.audioLanguages],
      specialEpisode: intents.every((item) => item.media.seasonNumber === 0),
    };
    const prepared = prepareFileResolvedEvidenceV1(profile, evidenceInput, {
      seriesPack: input.seriesPack,
      mediaIds: measured.mediaIds,
    });
    measureQuality(profile, prepared, measured.quality);
    const evidence = await collectResolvedEvidence(profile, prepared);
    const previous = measured.resolvedEvidence;
    if (
      previous !== undefined &&
      (previous.source !== evidence.source ||
        previous.sourceVersion !== evidence.sourceVersion)
    ) {
      evidence.protectedReasons.push("covered_profile_source_conflict");
    }
    // Multiple covered profiles may request different regex predicates over the same measured file.
    if (previous !== undefined) {
      const observations = new Map(
        [...previous.regex.observations, ...evidence.regex.observations].map(
          (item) => [JSON.stringify([item.pattern, item.value]), item],
        ),
      );
      evidence.regex.observations = [...observations.values()];
    }
    measured.resolvedEvidence = evidence;
  }
}
export function measureQuality(
  profile: ResolvedProfile,
  prepared: ResolvedEvidence,
  quality: string,
) {
  const definitions = qualityDefinitions(profile);
  const original = definitions.find(
    (item) => item.quality.id === prepared.release.qualityId,
  )?.quality;
  if (original === undefined) {
    prepared.protectedReasons.push("measured_quality_unknown");
    return;
  }
  const resolution = /-(720|1080|2160|480|576)p$/u.exec(quality)?.[1];
  // An upscale cannot turn camera footage into an HD source; bare CAM/TELESYNC labels keep their camera quality.
  if (
    cameraSource(original) &&
    (resolution !== undefined || quality === original.name)
  )
    return;
  const matched = definitions.filter(
    (item) =>
      item.quality.resolution === Number(resolution) &&
      item.quality.source === original.source &&
      item.quality.modifier === original.modifier,
  );
  if (matched.length === 1 && matched[0] !== undefined)
    prepared.release.qualityId = matched[0].quality.id;
  else prepared.protectedReasons.push("measured_quality_unknown");
}
