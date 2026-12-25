// The first script a browser loads uses these, `links.ts`, and
// `preset-categories.ts`. Keep Zod out of all three.

export const CHRONO_FILTERS = [
  "top10",
  "top20",
  "top50pct",
  "homepage",
  "all",
] as const;
export const CATEGORY_TAG_COLORS = [
  "NONE",
  "AMBER",
  "GREEN",
  "BLUE",
  "RED",
  "GRAY",
] as const;
export const CATEGORY_ACTIONS = ["OFF", "HIDE", "DIM", "TAG"] as const;
export const CATEGORY_THRESHOLDS = ["STRICT", "BALANCED", "BROAD"] as const;
export const SEARCH_TYPES = ["all", "story", "comment"] as const;
export const SEARCH_SORTS = ["relevance", "date"] as const;
export const SEARCH_RANGES = ["24h", "week", "month", "year", "all"] as const;

export const DEFAULT_ACCOUNT_PREFERENCES = {
  defaultHome: "top",
  chronoFilter: "all",
  palette: "classic",
  colorMode: "system",
  showKnownUsers: true,
  archiveProvider: "archive-today",
  xMirrorPreference: "original",
  dimMutedSubmissions: true,
  openExternalInNewTab: false,
} as const;

/** The option that equals `value`, for text from an address or storage. */
export function pickChoice<T extends string>(
  options: readonly T[],
  value: unknown,
): T | undefined {
  return options.find((option) => option === value);
}
