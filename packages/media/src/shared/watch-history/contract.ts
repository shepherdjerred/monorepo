import { z } from "zod";

export const WatchKindSchema = z.enum(["movie", "series"]);
export type WatchKind = z.infer<typeof WatchKindSchema>;

export const WatchSummarySourceSchema = z.enum(["plex", "tautulli", "mixed"]);
export type WatchSummarySource = z.infer<typeof WatchSummarySourceSchema>;

/** Per-viewer watch badge metadata attached to Discover, Search, and Title reads. */
export const ViewerWatchSchema = z.object({
  watched: z.literal(true),
  watchCount: z.number().int().positive(),
  episodesWatched: z.number().int().nonnegative(),
  firstWatchedAt: z.iso.datetime(),
  lastWatchedAt: z.iso.datetime(),
});
export type ViewerWatch = z.infer<typeof ViewerWatchSchema>;

export const WatchedCatalogItemSchema = z.object({
  kind: WatchKindSchema,
  tmdbId: z.number().int().positive(),
  title: z.string(),
  year: z.number().int().nullable(),
  posterPath: z.string().nullable(),
  watchCount: z.number().int().positive(),
  episodesWatched: z.number().int().nonnegative(),
  firstWatchedAt: z.iso.datetime(),
  lastWatchedAt: z.iso.datetime(),
  source: WatchSummarySourceSchema,
  onDisk: z.boolean(),
  mediaId: z.string().nullable(),
});
export type WatchedCatalogItem = z.infer<typeof WatchedCatalogItemSchema>;

export const WatchedCatalogStatsSchema = z.object({
  totalMovies: z.number().int().nonnegative(),
  totalSeries: z.number().int().nonnegative(),
  totalPlays: z.number().int().nonnegative(),
  earliestWatchedAt: z.iso.datetime().nullable(),
});
export type WatchedCatalogStats = z.infer<typeof WatchedCatalogStatsSchema>;

export const WatchedCatalogQuerySchema = z
  .object({
    kind: z.enum(["all", "movie", "series"]).default("all"),
    onDisk: z.enum(["all", "on_disk", "off_disk"]).default("all"),
    sort: z.enum(["recent", "most_watched", "title", "year"]).default("recent"),
    q: z.string().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(48),
    offset: z.coerce.number().int().nonnegative().default(0),
  })
  .strict();
export type WatchedCatalogQuery = z.infer<typeof WatchedCatalogQuerySchema>;

export const WatchedCatalogResponseSchema = z.object({
  items: z.array(WatchedCatalogItemSchema),
  totalCount: z.number().int().nonnegative(),
  hasMore: z.boolean(),
  stats: WatchedCatalogStatsSchema,
});
export type WatchedCatalogResponse = z.infer<
  typeof WatchedCatalogResponseSchema
>;

export const WatchHistoryEntrySchema = z
  .object({
    source: z.enum(["plex", "tautulli"]).default("plex"),
    viewSource: z.enum(["view", "last_watched"]).default("view"),
    sourceViewId: z
      .union([
        z.number().int().positive(),
        z.string().regex(/^[1-9]\d{0,18}$/u),
      ])
      .transform(Number)
      .optional(),
    serverMachineId: z.string().min(1).max(256).optional(),
    userId: z.uuid().optional(),
    plexAccountId: z.string().min(1).max(128).optional(),
    serverAccountId: z.string().min(1).max(128).optional(),
    guid: z.string().min(1).max(512).nullable().default(null),
    seriesGuid: z.string().min(1).max(512).nullable().default(null),
    tmdbId: z.number().int().positive().nullable().optional(),
    kind: z.enum(["movie", "series", "episode"]),
    title: z.string().max(500).default(""),
    seriesTitle: z.string().max(500).nullable().default(null),
    year: z.number().int().min(1800).max(3000).nullable().default(null),
    posterPath: z.string().max(500).nullable().default(null),
    seasonNumber: z.number().int().min(0).max(9999).nullable().default(null),
    episodeNumber: z.number().int().min(0).max(99_999).nullable().default(null),
    viewedAt: z.iso.datetime(),
    viewCount: z.number().int().positive().default(1),
  })
  .strict();
export type WatchHistoryEntry = z.infer<typeof WatchHistoryEntrySchema>;

export const PlexSettingsRowSchema = z.object({
  id: z.union([z.number().int().positive(), z.string()]).optional(),
  account_id: z.union([z.number().int(), z.string()]),
  guid: z.string().nullable().optional(),
  grandparent_guid: z.string().nullable().optional(),
  series_guid: z.string().nullable().optional(),
  view_count: z.number().int().nonnegative().nullable().optional(),
  last_viewed_at: z.union([z.number(), z.string()]).nullable().optional(),
  viewed_at: z.union([z.number(), z.string()]).nullable().optional(),
  title: z.string().nullable().optional(),
  grandparent_title: z.string().nullable().optional(),
  series_title: z.string().nullable().optional(),
  year: z.number().int().nullable().optional(),
  media_type: z.union([z.number().int(), z.string()]).nullable().optional(),
  kind: z.string().nullable().optional(),
  season_number: z.number().int().nullable().optional(),
  episode_number: z.number().int().nullable().optional(),
  parent_index: z.number().int().nullable().optional(),
  index: z.number().int().nullable().optional(),
});
export type PlexSettingsRow = z.infer<typeof PlexSettingsRowSchema>;

const NullableTautulliIntSchema = z.preprocess((value) => {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed === "") return null;
    if (/^-?\d+$/u.test(trimmed)) return Number(trimmed);
  }
  return value;
}, z.number().int().nullable());

export const TautulliSessionRowSchema = z.object({
  id: z.union([z.number().int().positive(), z.string()]).optional(),
  user_id: z.union([z.number().int(), z.string()]),
  rating_key: z.union([z.number().int(), z.string()]).optional(),
  started: z.number().int().positive().optional(),
  stopped: z.number().int().positive().optional(),
  duration: NullableTautulliIntSchema.transform((v) =>
    v !== null && v >= 0 ? v : undefined,
  ).optional(),
  percent_complete: z.number().min(0).max(100).optional(),
  media_type: z.string().default("movie"),
  full_title: z.string().nullable().optional(),
  title: z.string().nullable().optional(),
  grandparent_title: z.string().nullable().optional(),
  guid: z.string().nullable().optional(),
  grandparent_guid: z.string().nullable().optional(),
  year: NullableTautulliIntSchema.optional(),
  parent_media_index: NullableTautulliIntSchema.optional(),
  media_index: NullableTautulliIntSchema.optional(),
  season_number: NullableTautulliIntSchema.optional(),
  episode_number: NullableTautulliIntSchema.optional(),
});
export type TautulliSessionRow = z.infer<typeof TautulliSessionRowSchema>;

export const WatchHistoryImportRequestSchema = z.union([
  z
    .object({
      format: z.literal("normalized").optional(),
      serverMachineId: z.string().min(1).max(256).optional(),
      entries: z.array(WatchHistoryEntrySchema).max(5000),
    })
    .strict(),
  z
    .object({
      format: z.literal("plex_settings"),
      serverMachineId: z.string().min(1).max(256).optional(),
      rows: z.array(PlexSettingsRowSchema).max(5000),
    })
    .strict(),
  z
    .object({
      format: z.literal("tautulli"),
      serverMachineId: z.string().min(1).max(256).optional(),
      rows: z.array(TautulliSessionRowSchema).max(5000),
    })
    .strict(),
]);
export type WatchHistoryImportRequest = z.infer<
  typeof WatchHistoryImportRequestSchema
>;

export const WatchHistoryImportResultSchema = z.object({
  imported: z.number().int().nonnegative(),
  skippedUnmapped: z.number().int().nonnegative(),
  resolvedGuids: z.number().int().nonnegative(),
  unresolvedGuids: z.number().int().nonnegative(),
  summariesUpdated: z.number().int().nonnegative(),
});
export type WatchHistoryImportResult = z.infer<
  typeof WatchHistoryImportResultSchema
>;

export const HistoryCatalogRefSchema = z.object({
  kind: WatchKindSchema,
  tmdbId: z.number().int().positive(),
});
export type HistoryCatalogRef = z.infer<typeof HistoryCatalogRefSchema>;

export const HistoryAggregateStatsSchema = z.object({
  totalPlays: z.number().int().nonnegative(),
  uniqueTitles: z.number().int().nonnegative(),
  earliestWatchedAt: z.iso.datetime().nullable(),
});
export type HistoryAggregateStats = z.infer<typeof HistoryAggregateStatsSchema>;
