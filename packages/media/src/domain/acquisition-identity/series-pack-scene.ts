import type { ResolvedProfile } from "#domain/resolved-contract.ts";
import {
  UNREADABLE_SCENE,
  readScene,
  type ParsedScene,
} from "#domain/resolved-parser.ts";
import type { SeriesSeasonSetV1 } from "#shared/acquisition/series-pack-v1.ts";
import type { CoordinateSnapshot } from "#shared/acquisition/coordinates.ts";
import { parseEpisodeFileCoordinates } from "./parser.ts";
import { resolveEpisodeCoordinates } from "./coordinates.ts";
import { parseSeriesSeasonSetV1 } from "./series-season-set.ts";

/** This new grammar parses the literal range; it never retitles a provider label for the old parser. */
export function parseResolvedSeriesPackSceneV1(
  profile: ResolvedProfile,
  title: string,
  range: SeriesSeasonSetV1,
): ParsedScene {
  const parsed = parseSeriesSeasonSetV1(title);
  if (
    profile.source !== "sonarr" ||
    parsed.status !== "resolved" ||
    parsed.range.raw !== range.raw ||
    parsed.range.start !== range.start ||
    parsed.range.end !== range.end
  )
    return UNREADABLE_SCENE;
  const start = title.indexOf(range.raw);
  return sceneWithMarker(profile, {
    title,
    start,
    end: start + range.raw.length,
    releaseTitle: title.replace(/\.(?:mkv|mp4|avi|m4v)$/iu, ""),
  });
}

/** A real member has its own literal numbering and quality label, independently of the pack title. */
export function parseResolvedSeriesPackMemberV1(
  profile: ResolvedProfile,
  input: {
    filename: string;
    releaseTitle: string;
    coordinates: CoordinateSnapshot;
    coverage: readonly string[];
  },
): ParsedScene {
  const parsed = parseEpisodeFileCoordinates(input.filename);
  const resolved = resolveEpisodeCoordinates(parsed, input.coordinates);
  if (
    profile.source !== "sonarr" ||
    resolved.status !== "resolved" ||
    resolved.mediaIds.length !== input.coverage.length ||
    resolved.mediaIds.some((id) => !input.coverage.includes(id))
  )
    return UNREADABLE_SCENE;
  const marker = /[ ._]S\d{1,3}E\d{1,4}(?:-?E\d{1,4})?[ ._]/iu.exec(
    input.filename,
  );
  if (marker === null) return UNREADABLE_SCENE;
  return sceneWithMarker(profile, {
    title: input.filename,
    start: marker.index + 1,
    end: marker.index + marker[0].length - 1,
    releaseTitle: input.releaseTitle.replace(/\.(?:mkv|mp4|avi|m4v)$/iu, ""),
  });
}

function sceneWithMarker(
  profile: ResolvedProfile,
  input: { title: string; start: number; end: number; releaseTitle: string },
): ParsedScene {
  const { title, start, end } = input;
  if (
    start < 1 ||
    !/[ ._]/u.test(title[start - 1] ?? "") ||
    !/[ ._]/u.test(title[end] ?? "")
  )
    return UNREADABLE_SCENE;
  return readScene(profile, {
    name: title.replace(/\.(?:mkv|mp4|avi|m4v)$/iu, ""),
    start: end,
    releaseTitle: input.releaseTitle,
  });
}
