import type { MediaKind, ReleaseAttributes } from "#shared/contract.ts";
import { TECHNICAL_START, episodeEvidence } from "./release-name/episodes.ts";
import { statedLanguages } from "./release-name/languages.ts";
import {
  isTitle,
  joinedTitle,
  normalizeMediaTitle,
  titleSpelling,
} from "./release-name/title.ts";
import { unconfirmedYear } from "./release-name/year.ts";

export type ParsedReleaseName = {
  title: string;
  year: number | null;
  season: number | null;
  episodes: number[];
  absoluteEpisodes: number[];
  seasonPack: boolean;
  quality: string;
  codec: string;
  audioLanguages: string[];
  scoreTags: string[];
};

export type ReleaseMatchInput = {
  id: string;
  providerId: string;
  title: string;
  sizeBytes: number;
  media: {
    id: string;
    kind: MediaKind;
    title: string;
    year: number | null;
    seriesTitle?: string;
    seriesYear?: number;
    /** No comparably known series shares this title, so a release may omit the year. */
    seriesTitleDistinct?: boolean;
    seasonNumber?: number;
    episodeNumber?: number;
    aliases?: readonly string[];
    externalIds?: Readonly<Record<string, string>>;
  };
  knownEpisodes?: readonly {
    mediaId: string;
    season: number;
    episode: number;
    absoluteNumber?: number;
  }[];
  externalIds?: Readonly<Record<string, string>>;
  audioLanguages?: readonly string[];
  /** Owner-authorized mapping, scoped to this exact release name and known item IDs. */
  manualMapping?: { releaseTitle: string; mediaIds: readonly string[] };
};

function sourceQuality(name: string, metadataStart: number): string {
  const suffix = name.slice(metadataStart);
  if (/\b(?:HD)?CAM\b/iu.test(suffix)) return "CAM";
  if (/\b(?:TELESYNC|HDTS)\b/iu.test(suffix)) return "TELESYNC";
  const resolution =
    /\b(2160|1080|720|576|480)[pi]\b/iu.exec(name)?.[1] ??
    (/\b4K\b/iu.test(name) ? "2160" : null);
  if (resolution === null) return "unknown";
  const sources: readonly [string, RegExp][] = [
    ["Remux", /\bREMUX\b/iu],
    ["Bluray", /\b(?:Blu[ ._-]?Ray|BDRip|BRRip)\b/iu],
    ["WEB", /\bWEB[ ._-]?DL\b/iu],
    ["WEBrip", /\bWEB[ ._-]?Rip\b/iu],
    ["HDTV", /\bHDTV\b/iu],
  ];
  const source =
    sources.find(([kind, pattern]) =>
      pattern.test(kind === "Bluray" ? name.slice(metadataStart) : name),
    )?.[0] ?? "unknown";
  return `${source}-${resolution}p`;
}

function tags(name: string): string[] {
  const result: string[] = [];
  const patterns: readonly [string, RegExp][] = [
    ["HDR", /\bHDR(?:10)?\b/iu],
    ["HDR10+", /\bHDR10\+/iu],
    ["DV", /\b(?:DV|DoVi|Dolby[ ._-]?Vision)\b/iu],
    ["DD+ATMOS", /\b(?:DDP|DD\+|EAC3)[ .\d_-]*Atmos\b/iu],
    ["TrueHD", /\bTrueHD\b/iu],
    ["DTS-X", /\bDTS[ .:_-]?X\b/iu],
    ["REPACK", /\bREPACK\d*\b/iu],
    ["PROPER", /\bPROPER\b/iu],
  ];
  for (const [tag, pattern] of patterns)
    if (pattern.test(name)) result.push(tag);
  const group = /-(?<group>[\p{L}\d]+)(?:\.(?:mkv|mp4|avi))?$/u.exec(name)
    ?.groups?.["group"];
  if (group !== undefined) result.push(`group:${group}`);
  return result;
}

function ripMetadataStart(
  identity: string,
  lastYear: RegExpExecArray | undefined,
  boundary: number,
): number {
  if (lastYear === undefined) return boundary;
  const yearEnd = lastYear.index + lastYear[0].length;
  const suffix = identity.slice(yearEnd);
  const camera = /^[ ._-]+(?<marker>HDCAM|CAM|TELESYNC|HDTS)\b/iu.exec(suffix);
  const marker = camera?.groups?.["marker"];
  if (camera !== null && marker !== undefined)
    return yearEnd + camera[0].length - marker.length;
  const rip = /\b(?:BDRip|BRRip)\b/iu.exec(suffix);
  // A rip tag may precede resolution; words before the final release year
  // remain title text, including a genuine movie named "BRRip".
  return rip !== null && normalizeMediaTitle(suffix) === rip[0].toLowerCase()
    ? yearEnd + rip.index
    : boundary;
}

/** The title without the site that lists it: "www.UIndex.org - The Simpsons". */
function releaseTitle(title: string): string {
  return titleSpelling(title.replace(/^[ [(]*www\.[^\s\])]+[\s\])-]*/iu, ""));
}

/** After a film's year, these name something else than the film. */
const OTHER_WORK =
  /\b(?:bonus|extras?|featurettes?|making of|behind the scenes|trailers?|sample|soundtrack|ost|score|collection|trilogy|quadrilogy|part|vol|volume|chapter|commentary|fan ?edit|documentary)\b/u;

export function parseReleaseName(value: string): ParsedReleaseName {
  const name = value
    .replaceAll("_", " ")
    .replace(/\b(\d{1,2})(?:st|nd|rd|th)[ .-]Season\b/iu, "Season $1")
    .replace(/^\[[^\]]+\][ ._-]*/u, "")
    .replace(/\.(?:mkv|mp4|avi|ts)$/iu, "");
  const evidence = episodeEvidence(name, value.startsWith("["));
  const technicalIndex = name.search(TECHNICAL_START);
  let end =
    [evidence.index, technicalIndex]
      .filter((index) => index >= 0)
      .sort((left, right) => left - right)[0] ?? name.length;
  const beforeSource = name.slice(0, end);
  const years = [...beforeSource.matchAll(/\b(?:19|20)\d{2}\b/gu)];
  const lastYear = years.at(-1);
  end = ripMetadataStart(beforeSource, lastYear, end);
  const identity = name.slice(0, end);
  // A film's year ends its title: "Avatar 2009 EXTENDED REMASTERED 1080p". Its
  // cut is read separately. A series may carry a name after the year.
  const afterYear =
    lastYear === undefined
      ? ""
      : normalizeMediaTitle(
          identity.slice(lastYear.index + lastYear[0].length),
        );
  const yearIsSuffix =
    lastYear !== undefined &&
    (afterYear.length === 0 ||
      (evidence.index === -1 && !OTHER_WORK.test(afterYear))) &&
    normalizeMediaTitle(identity.slice(0, lastYear.index)).length > 0;
  const title = yearIsSuffix ? identity.slice(0, lastYear.index) : identity;
  return {
    title: releaseTitle(title),
    year: yearIsSuffix ? Number(lastYear[0]) : null,
    season: evidence.season,
    episodes: evidence.episodes,
    absoluteEpisodes: evidence.absoluteEpisodes,
    seasonPack: evidence.seasonPack,
    quality: sourceQuality(name, end),
    codec: /\b(?:HEVC|[hx][ ._-]?265)\b/iu.test(name)
      ? "HEVC"
      : /\b(?:AVC|[hx][ ._-]?264)\b/iu.test(name)
        ? "H264"
        : /\bAV1\b/iu.test(name)
          ? "AV1"
          : "unknown",
    audioLanguages: statedLanguages(
      name.slice(yearIsSuffix ? lastYear.index : end),
    ),
    scoreTags: tags(name),
  };
}

function matchIds(input: ReleaseMatchInput): "match" | "conflict" | "unknown" {
  const expected = input.media.externalIds ?? {};
  let matched = false;
  for (const [namespace, value] of Object.entries(input.externalIds ?? {})) {
    const wanted = expected[namespace];
    if (wanted === undefined) continue;
    if (wanted !== value) return "conflict";
    matched = true;
  }
  return matched ? "match" : "unknown";
}

function resolveCoverage(
  input: ReleaseMatchInput,
  parsed: ParsedReleaseName,
): { mediaIds: string[]; reason: string | null } {
  const media = input.media;
  if (media.kind === "movie") {
    return parsed.season !== null || parsed.absoluteEpisodes.length > 0
      ? { mediaIds: [], reason: "movie_contains_episode_numbering" }
      : { mediaIds: [media.id], reason: null };
  }
  const known = input.knownEpisodes ?? [];
  if (parsed.absoluteEpisodes.length > 0) {
    const matches = parsed.absoluteEpisodes.map((number) =>
      known.filter((episode) => episode.absoluteNumber === number),
    );
    if (matches.some((episodes) => episodes.length !== 1))
      return { mediaIds: [], reason: "absolute_numbering_unmapped" };
    return {
      mediaIds: matches.flatMap((episodes) =>
        episodes.map((episode) => episode.mediaId),
      ),
      reason: null,
    };
  }
  if (parsed.season === null)
    return { mediaIds: [], reason: "episode_coverage_missing" };
  if (parsed.seasonPack) {
    const episodes = known.filter(
      (episode) => episode.season === parsed.season,
    );
    return episodes.length === 0
      ? { mediaIds: [], reason: "season_coverage_unknown" }
      : { mediaIds: episodes.map((episode) => episode.mediaId), reason: null };
  }
  if (parsed.episodes.length === 0)
    return { mediaIds: [], reason: "episode_range_invalid" };
  if (
    known.length === 0 &&
    media.kind === "episode" &&
    parsed.episodes.length === 1 &&
    parsed.season === media.seasonNumber &&
    parsed.episodes[0] === media.episodeNumber
  )
    return { mediaIds: [media.id], reason: null };
  const matches = parsed.episodes.map((number) =>
    known.filter(
      (episode) =>
        episode.season === parsed.season && episode.episode === number,
    ),
  );
  if (matches.some((episodes) => episodes.length !== 1))
    return { mediaIds: [], reason: "episode_numbering_unmapped" };
  return {
    mediaIds: matches.flatMap((episodes) =>
      episodes.map((episode) => episode.mediaId),
    ),
    reason: null,
  };
}

function identityReasons(
  input: ReleaseMatchInput,
  parsed: ParsedReleaseName,
  ids: ReturnType<typeof matchIds>,
): string[] {
  const catalogTitle = input.media.seriesTitle ?? input.media.title;
  const reasons: string[] = [];
  const expectedYear =
    input.media.kind === "movie" ? input.media.year : input.media.seriesYear;
  if (ids === "conflict") reasons.push("external_identity_conflict");
  if (
    ids !== "match" &&
    !isTitle(parsed.title, [catalogTitle, ...(input.media.aliases ?? [])])
  )
    reasons.push("title_mismatch");
  if (
    expectedYear !== undefined &&
    expectedYear !== null &&
    parsed.year !== null &&
    expectedYear !== parsed.year
  )
    reasons.push("year_mismatch");
  const unconfirmed = unconfirmedYear(input.media, {
    year: parsed.year,
    title: joinedTitle(parsed.title),
    catalogTitle: joinedTitle(catalogTitle),
  });
  if (ids !== "match" && unconfirmed !== null) reasons.push(unconfirmed);
  return reasons;
}

function applyManualMapping(
  input: ReleaseMatchInput,
  ids: ReturnType<typeof matchIds>,
): string[] | null {
  const manual = input.manualMapping;
  if (ids !== "conflict" && manual?.releaseTitle === input.title) {
    const allowed = new Set([
      input.media.id,
      ...(input.knownEpisodes ?? []).map((episode) => episode.mediaId),
    ]);
    if (
      manual.mediaIds.length === 0 ||
      manual.mediaIds.some((id) => !allowed.has(id))
    )
      throw new Error("Manual release mapping references unknown media");
    return [...new Set(manual.mediaIds)];
  }
  return null;
}

function confidence(
  reasons: readonly string[],
): ReleaseAttributes["identityConfidence"] {
  if (reasons.length === 0) return "exact";
  return reasons.some(
    (reason) =>
      reason.includes("mismatch") ||
      reason.includes("conflict") ||
      reason === "movie_contains_episode_numbering",
  )
    ? "mismatch"
    : "ambiguous";
}

export function matchRelease(input: ReleaseMatchInput): {
  attributes: ReleaseAttributes;
  reasons: string[];
  parsed: ParsedReleaseName;
} {
  const parsed = parseReleaseName(input.title);
  const ids = matchIds(input);
  const reasons = identityReasons(input, parsed, ids);
  const coverage = resolveCoverage(input, parsed);
  if (coverage.reason !== null) reasons.push(coverage.reason);
  const manual = applyManualMapping(input, ids);
  if (manual !== null) {
    coverage.mediaIds = manual;
    reasons.splice(0);
  }
  if (
    input.media.kind === "episode" &&
    !coverage.mediaIds.includes(input.media.id)
  )
    reasons.push("requested_episode_missing");
  return {
    attributes: {
      id: input.id,
      providerId: input.providerId,
      title: input.title,
      sizeBytes: input.sizeBytes,
      mediaIds: coverage.mediaIds,
      identityConfidence: confidence(reasons),
      quality: parsed.quality,
      codec: parsed.codec,
      audioLanguages: [
        ...new Set([...(input.audioLanguages ?? []), ...parsed.audioLanguages]),
      ],
      scoreTags: parsed.scoreTags,
    },
    reasons,
    parsed,
  };
}
