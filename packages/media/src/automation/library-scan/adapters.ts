import { stat } from "node:fs/promises";
import { normalizeMediaTitle } from "#domain/release-name/title.ts";
import type { TmdbClient, TmdbTitle } from "#integrations/tmdb.ts";
import type { ProbedFileFacts } from "#shared/library-scan/contract.ts";
import {
  REGION_QUALIFIER,
  type CatalogResolver,
  type ResolvedCatalogTarget,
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

function parseDateYear(date: string): number | null {
  return date.length >= 4 ? Number(date.slice(0, 4)) : null;
}

/** Sonarr marks regional remakes in the folder name; TMDB marks them by origin country. */
function splitRegion(title: string): { title: string; country: string | null } {
  const region = REGION_QUALIFIER.exec(title)?.[1]?.toUpperCase();
  if (region === undefined) return { title, country: null };
  return {
    title: title.replace(REGION_QUALIFIER, "").trim(),
    country: region === "UK" ? "GB" : region,
  };
}

function describeTitle(item: TmdbTitle) {
  return item.media_type === "movie"
    ? { id: item.id, title: item.title, date: item.release_date, countries: [] }
    : {
        id: item.id,
        title: item.name,
        date: item.first_air_date,
        countries: item.origin_country ?? [],
      };
}

export function createTmdbCatalogResolver(
  tmdb: Pick<TmdbClient, "search">,
): CatalogResolver {
  const cache = new Map<string, ResolvedCatalogTarget | null>();
  return async (parsed) => {
    const wanted = splitRegion(
      parsed.kind === "movie" ? parsed.title : parsed.seriesTitle,
    );
    const normalized = normalizeMediaTitle(wanted.title);
    const key = `${parsed.kind}:${normalized}:${wanted.country ?? ""}:${String(parsed.year ?? "")}`;
    if (cache.has(key)) return cache.get(key) ?? null;

    const response = await tmdb.search(wanted.title, 1);
    const wantedType = parsed.kind === "movie" ? "movie" : "tv";
    const matches = response.results
      .filter((item) => item.media_type === wantedType)
      .map((item) => describeTitle(item))
      .filter(
        (item) =>
          normalizeMediaTitle(item.title) === normalized &&
          (parsed.year === null || parseDateYear(item.date) === parsed.year) &&
          (wanted.country === null || item.countries.includes(wanted.country)),
      );
    // Several namesakes are never guessed between; the scan reports the file instead.
    const pick = matches.length === 1 ? matches[0] : undefined;
    const resolved =
      pick === undefined
        ? null
        : {
            tmdbId: pick.id,
            title: pick.title,
            year: parseDateYear(pick.date),
          };
    cache.set(key, resolved);
    return resolved;
  };
}
