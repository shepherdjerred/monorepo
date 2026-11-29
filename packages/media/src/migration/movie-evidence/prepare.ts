import type { ResolvedProfile } from "#domain/resolved-contract.ts";
import type { MovieCutEvidenceV2 } from "#shared/movie-editions/cut-v2.ts";
import {
  MovieResolvedEvidenceV5Schema,
  ResolvedEvidenceSchema,
} from "#domain/resolved-evidence.ts";
import { movieTitleWithoutCutMarkers } from "#domain/editions/release-v4.ts";
import {
  prepareResolvedEvidence,
  type EvidenceInput,
} from "#migration/runtime-evidence.ts";

/** Versioned movie parsing: only assessed cut spans are removed for quality grammar. */
export function prepareResolvedMovieEvidenceV4(
  profile: ResolvedProfile,
  input: EvidenceInput,
  cut: MovieCutEvidenceV2,
) {
  const evidence = prepareResolvedEvidence(profile, {
    ...input,
    title: movieTitleWithoutCutMarkers(input.title, cut),
  });
  const spans = cut.texts[0]?.canonicalSpans;
  const name = spans?.[0];
  const base = input.title.replace(/\.(?:mkv|mp4|avi|m4v)$/iu, "");
  if (evidence.protectedReasons.length > 0) return evidence;
  if (
    profile.source !== "radarr" ||
    spans?.length !== 1 ||
    name?.start !== 0 ||
    name.end > base.length
  )
    return ResolvedEvidenceSchema.parse({
      ...evidence,
      parserVersion: "scene-movie-v4",
      protectedReasons: ["movie_resolved_title_unsupported"],
    });
  // ReleaseTitleSpecification matches SimpleReleaseTitle, retaining cut tokens.
  // https://raw.githubusercontent.com/Radarr/Radarr/v6.4.4.10685/src/NzbDrone.Core/CustomFormats/Specifications/ReleaseTitleSpecification.cs
  const simple = `${base.slice(0, name.end).includes(".") ? "A.Movie" : "A Movie"}${base.slice(name.end)}`;
  return ResolvedEvidenceSchema.parse({
    ...evidence,
    parserVersion: "scene-movie-v4",
    release: { ...evidence.release, releaseTitle: simple },
  });
}

/** Parse quality after the validated movie name. Keep the literal suffix for custom formats. */
export function prepareResolvedMovieEvidenceV5(
  profile: ResolvedProfile,
  input: EvidenceInput,
  cut: MovieCutEvidenceV2,
) {
  if (profile.source !== "radarr")
    throw new Error("Movie quality evidence requires a Radarr profile");

  const title = movieTitleWithoutCutMarkers(input.title, cut);
  const primary = cut.texts[0];
  const name = primary?.canonicalSpans[0];
  const base = input.title.replace(/\.(?:mkv|mp4|avi|m4v)$/iu, "");
  const validPrefix =
    primary !== undefined &&
    name?.start === 0 &&
    name.end > 0 &&
    name.end <= base.length &&
    input.title.length <= 4096 &&
    primary.canonicalSpans.every(
      ({ start, end }) => start === 0 && end === name.end,
    ) &&
    primary.markers.every(({ start }) => start >= name.end);
  if (!validPrefix) {
    const evidence = prepareResolvedEvidence(profile, input);
    return MovieResolvedEvidenceV5Schema.parse({
      ...evidence,
      parserVersion: "scene-movie-v5",
      protectedReasons: ["movie_resolved_title_unsupported"],
    });
  }

  const prefix = base.slice(0, name.end).includes(".") ? "A.Movie" : "A Movie";
  const suffix = title
    .slice(name.end)
    .replace(/([ ._]2160p)[ ._]+uhd(?=[ ._]+bluray[ ._])/iu, "$1")
    .replace(
      /([ ._]2160p[ ._]+bluray)[ ._]+hybrid(?=[ ._]+remux[ ._-])/iu,
      "$1",
    );
  const evidence = prepareResolvedEvidence(profile, {
    ...input,
    title: prefix + suffix,
  });
  return MovieResolvedEvidenceV5Schema.parse({
    ...evidence,
    parserVersion: "scene-movie-v5",
    release:
      evidence.protectedReasons.length > 0
        ? evidence.release
        : { ...evidence.release, releaseTitle: prefix + base.slice(name.end) },
  });
}
