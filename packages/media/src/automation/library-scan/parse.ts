import path from "node:path";
import { parseReleaseName } from "#domain/release-parser.ts";
import type { ProbedFileFacts } from "#shared/library-scan/contract.ts";

export const VIDEO_EXTENSIONS = new Set([
  ".mkv",
  ".mp4",
  ".m4v",
  ".avi",
  ".mov",
  ".ts",
  ".webm",
]);

const SKIPPED_NAMES = new Set(["Thumbs.db", ".DS_Store"]);
const TMDB_TAG = /[[{]tmdb[-=](\d+)[\]}]/iu;
const YEAR_IN_PARENS = /\((\d{4})\)/u;
/** Sonarr's suffix for a regional remake, such as "The Office (US)". */
export const REGION_QUALIFIER = /\s*\((US|UK|AU|CA|NZ)\)\s*$/iu;
const SEASON_DIR = /^season[ ._-]*\d+$/iu;

export type ParsedMovieFile = {
  kind: "movie";
  tmdbId: number | null;
  title: string;
  year: number | null;
  relativePath: string;
  absolutePath: string;
};

export type ParsedEpisodeFile = {
  kind: "episode";
  tmdbId: number | null;
  seriesTitle: string;
  year: number | null;
  seasonNumber: number;
  episodeNumbers: number[];
  relativePath: string;
  absolutePath: string;
};

export type ParsedLibraryFile = ParsedMovieFile | ParsedEpisodeFile;

export type ResolvedCatalogTarget = {
  tmdbId: number;
  title: string;
  year: number | null;
};

export type CatalogResolver = (
  parsed: ParsedLibraryFile,
) => Promise<ResolvedCatalogTarget | null>;

export type FileProber = (absolutePath: string) => Promise<ProbedFileFacts>;

export function shouldSkipEntry(name: string): boolean {
  return (
    name.startsWith(".") || name.startsWith("@") || SKIPPED_NAMES.has(name)
  );
}

export function isVideoFile(filename: string): boolean {
  return VIDEO_EXTENSIONS.has(path.extname(filename).toLowerCase());
}

export function extractTmdbId(relativePath: string): number | null {
  const segments = relativePath.split("/").filter(Boolean).reverse();
  for (const segment of segments) {
    const match = TMDB_TAG.exec(segment);
    if (match?.[1] !== undefined) {
      const value = Number(match[1]);
      if (Number.isSafeInteger(value) && value > 0) return value;
    }
  }
  return null;
}

function stripIdentityTags(value: string): string {
  return value
    .replaceAll(/[[{](?:tmdb|imdb|tvdb)[-=][^\]}]+[\]}]/giu, " ")
    .replaceAll(/\{edition-[^}]+\}/giu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim();
}

function parseFolderTitleYear(folder: string): {
  title: string;
  year: number | null;
} {
  const cleaned = stripIdentityTags(folder);
  const yearMatch = YEAR_IN_PARENS.exec(cleaned);
  if (yearMatch?.[1] !== undefined) {
    const parsedYear = Number(yearMatch[1]);
    const before = cleaned.slice(0, yearMatch.index).trim();
    if (before.length > 0 && parsedYear >= 1888 && parsedYear <= 2100) {
      return { title: before, year: parsedYear };
    }
  }
  // Release parsing strips the parentheses that tell a region from a title word.
  if (REGION_QUALIFIER.test(cleaned)) return { title: cleaned, year: null };
  const release = parseReleaseName(cleaned);
  const title = release.title.length > 0 ? release.title : cleaned;
  return { title, year: release.year };
}

function firstNonEmpty(...values: (string | undefined)[]): string {
  for (const value of values) {
    if (value !== undefined && value.length > 0) return value;
  }
  return "";
}

function preparePath(relativePath: string) {
  const normalized = relativePath.replaceAll("\\", "/");
  const segments = normalized.split("/").filter(Boolean);
  const filename = segments.at(-1);
  if (filename === undefined) return null;
  return {
    normalized,
    segments,
    tmdbId: extractTmdbId(normalized),
    parsed: parseReleaseName(stripIdentityTags(path.parse(filename).name)),
  };
}

export function parseMoviePath(
  absolutePath: string,
  relativePath: string,
): ParsedMovieFile | null {
  const prepared = preparePath(relativePath);
  if (prepared === null) return null;
  const parent =
    prepared.segments.length > 1 ? prepared.segments.at(-2) : undefined;
  const fromFolder = parent === undefined ? null : parseFolderTitleYear(parent);
  const title = firstNonEmpty(fromFolder?.title, prepared.parsed.title);
  const year = fromFolder?.year ?? prepared.parsed.year ?? null;
  if (prepared.tmdbId === null && title.length === 0) return null;
  return {
    kind: "movie",
    tmdbId: prepared.tmdbId,
    title: title.length > 0 ? title : `TMDB ${String(prepared.tmdbId)}`,
    year,
    relativePath: prepared.normalized,
    absolutePath,
  };
}

export function parseTvPath(
  absolutePath: string,
  relativePath: string,
): ParsedEpisodeFile | null {
  const prepared = preparePath(relativePath);
  if (prepared === null) return null;
  if (prepared.parsed.season === null || prepared.parsed.episodes.length === 0)
    return null;
  const firstDir =
    prepared.segments.length > 1 ? prepared.segments[0] : undefined;
  const fromFolder =
    firstDir !== undefined && !SEASON_DIR.test(firstDir)
      ? parseFolderTitleYear(firstDir)
      : null;
  const seriesTitle = firstNonEmpty(fromFolder?.title, prepared.parsed.title);
  const year = fromFolder?.year ?? prepared.parsed.year ?? null;
  if (prepared.tmdbId === null && seriesTitle.length === 0) return null;
  return {
    kind: "episode",
    tmdbId: prepared.tmdbId,
    seriesTitle:
      seriesTitle.length > 0 ? seriesTitle : `TMDB ${String(prepared.tmdbId)}`,
    year,
    seasonNumber: prepared.parsed.season,
    episodeNumbers: prepared.parsed.episodes,
    relativePath: prepared.normalized,
    absolutePath,
  };
}
