import type { CatalogFeed } from "#shared/catalog/contract.ts";

const TRENDING_CROSSOVER_MIN_VOTES = 500;
const EXCLUDED_TV_GENRES = "10763,10766,10767"; // News, Soap, Talk

function isoUtcDate(offsetDays = 0): string {
  const date = new Date(Date.now() + offsetDays * 86_400_000);
  return date.toISOString().slice(0, 10);
}

/**
 * Keep English titles and major global crossover hits (e.g. Squid Game,
 * Parasite) on Trending while filtering out obscure regional releases.
 */
export function isRelevantTrendingTitle(item: {
  original_language: string;
  vote_count?: number | undefined;
  overview: string;
}): boolean {
  if (item.original_language === "en") return true;
  return (
    (item.vote_count ?? 0) >= TRENDING_CROSSOVER_MIN_VOTES &&
    item.overview.trim().length > 0
  );
}

/**
 * TMDB endpoints behind each discover feed. Browse feeds are US/English-focused
 * via `/discover` (excluding daily News/Soap/Talk TV genres); `trending` mixes
 * movies and series and filters non-English results to major crossover hits.
 */
export const discoverFeeds = {
  trending: {
    path: "trending/all/week",
    params: () => ({ language: "en-US" }),
    media: "mixed",
  },
  popular_movies: {
    path: "discover/movie",
    params: () => ({
      language: "en-US",
      region: "US",
      with_original_language: "en",
      sort_by: "popularity.desc",
      "vote_count.gte": "50",
    }),
    media: "movie",
  },
  popular_series: {
    path: "discover/tv",
    params: () => ({
      language: "en-US",
      watch_region: "US",
      with_original_language: "en",
      without_genres: EXCLUDED_TV_GENRES,
      sort_by: "popularity.desc",
      "vote_count.gte": "25",
    }),
    media: "tv",
  },
  upcoming_movies: {
    path: "discover/movie",
    params: () => ({
      language: "en-US",
      region: "US",
      with_original_language: "en",
      "primary_release_date.gte": isoUtcDate(0),
      sort_by: "popularity.desc",
    }),
    media: "movie",
  },
  on_the_air: {
    path: "discover/tv",
    params: () => ({
      language: "en-US",
      watch_region: "US",
      with_original_language: "en",
      without_genres: EXCLUDED_TV_GENRES,
      "air_date.gte": isoUtcDate(0),
      "air_date.lte": isoUtcDate(7),
      sort_by: "popularity.desc",
    }),
    media: "tv",
  },
} as const satisfies Record<
  CatalogFeed,
  {
    path: string;
    params: () => Record<string, string>;
    media: "mixed" | "movie" | "tv";
  }
>;
