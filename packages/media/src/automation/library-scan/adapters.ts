import { stat } from "node:fs/promises";
import { normalizeMediaTitle } from "#domain/release-parser.ts";
import { inspectMedia, type MediaProbe } from "#filesystem/media-tools.ts";
import type { TmdbClient } from "#integrations/tmdb.ts";
import type {
  CatalogResolver,
  FileProber,
  ProbedFileFacts,
  ResolvedCatalogTarget,
} from "./parse.ts";

export async function defaultProbeFile(
  absolutePath: string,
): Promise<ProbedFileFacts> {
  const info = await stat(absolutePath);
  return {
    sizeBytes: BigInt(info.size),
    mtimeMs: Math.trunc(info.mtimeMs),
  };
}

function uniqueStreamLanguages(
  probe: MediaProbe,
  codecType: "audio" | "subtitle",
): string[] {
  return [
    ...new Set(
      probe.streams
        .filter((stream) => stream.codec_type === codecType)
        .flatMap((stream) =>
          stream.tags?.language === undefined ? [] : [stream.tags.language],
        ),
    ),
  ].sort();
}

function summarizeProbe(probe: MediaProbe): Partial<ProbedFileFacts> {
  const video = probe.streams.find((stream) => stream.codec_type === "video");
  const audioLanguages = uniqueStreamLanguages(probe, "audio");
  const subtitleLanguages = uniqueStreamLanguages(probe, "subtitle");
  return {
    durationSeconds: Math.round(Number(probe.format.duration)),
    formatName: probe.format.format_name,
    ...(video?.codec_name === undefined
      ? {}
      : { videoCodec: video.codec_name }),
    ...(video?.height === undefined ? {} : { videoHeight: video.height }),
    ...(audioLanguages.length === 0 ? {} : { audioLanguages }),
    ...(subtitleLanguages.length === 0 ? {} : { subtitleLanguages }),
  };
}

export function createFfprobeFileProber(): FileProber {
  return async (absolutePath: string): Promise<ProbedFileFacts> => {
    const base = await defaultProbeFile(absolutePath);
    try {
      const probe = await inspectMedia(absolutePath);
      return { ...base, ...summarizeProbe(probe) };
    } catch {
      return base;
    }
  };
}

function parseDateYear(date: string): number | null {
  return date.length >= 4 ? Number(date.slice(0, 4)) : null;
}

export function createTmdbCatalogResolver(tmdb: TmdbClient): CatalogResolver {
  const cache = new Map<string, ResolvedCatalogTarget | null>();
  return async (parsed) => {
    const rawTitle =
      parsed.kind === "movie" ? parsed.title : parsed.seriesTitle;
    const normalized = normalizeMediaTitle(rawTitle);
    const key = `${parsed.kind}:${normalized}:${String(parsed.year ?? "")}`;
    if (cache.has(key)) return cache.get(key) ?? null;

    const response = await tmdb.search(rawTitle, 1);
    const wantedType = parsed.kind === "movie" ? "movie" : "tv";
    const matches = response.results.filter((item) => {
      if (item.media_type !== wantedType) return false;
      const itemTitle = item.media_type === "movie" ? item.title : item.name;
      const itemYear = parseDateYear(
        item.media_type === "movie" ? item.release_date : item.first_air_date,
      );
      return (
        normalizeMediaTitle(itemTitle) === normalized &&
        (parsed.year === null || itemYear === parsed.year)
      );
    });
    const first = matches.length === 1 ? matches[0] : undefined;
    const resolved =
      first === undefined
        ? null
        : {
            tmdbId: first.id,
            title: first.media_type === "movie" ? first.title : first.name,
            year: parseDateYear(
              first.media_type === "movie"
                ? first.release_date
                : first.first_air_date,
            ),
          };
    cache.set(key, resolved);
    return resolved;
  };
}
