import { z } from "zod";
import { CapacityViewSchema } from "#shared/capacity/view.ts";
import { RuntimeStateSchema } from "#shared/runtime/contract.ts";

/**
 * Default Maintainerr-style stale-library age thresholds:
 * - Unwatched stale threshold: days after a title becomes available with zero watches.
 * - Watched stale threshold: days since the last watch before reminder / leaving-soon.
 */
export const DEFAULT_STALE_LIBRARY_RULES = Object.freeze({
  unwatchedStaleDays: 30,
  watchedStaleDays: 60,
  gracePeriodDays: 7,
  quarantineDays: 7,
});

export const UpdateStaleLibraryRulesSchema = z.strictObject({
  unwatchedStaleDays: z.int().min(7).max(365),
  watchedStaleDays: z.int().min(7).max(365),
});
export type UpdateStaleLibraryRules = z.infer<
  typeof UpdateStaleLibraryRulesSchema
>;

export const StaleLibraryRulesViewSchema = z.strictObject({
  unwatchedStaleDays: z.int().min(7).max(365),
  watchedStaleDays: z.int().min(7).max(365),
  gracePeriodDays: z.int().positive(),
  quarantineDays: z.int().positive(),
  updatedAt: z.iso.datetime().nullable(),
});
export type StaleLibraryRulesView = z.infer<typeof StaleLibraryRulesViewSchema>;

export const LibraryScanSummarySchema = z.strictObject({
  scannedFiles: z.int().nonnegative(),
  adoptedMovies: z.int().nonnegative(),
  adoptedEpisodes: z.int().nonnegative(),
  updatedAssets: z.int().nonnegative(),
  removedFiles: z.int().nonnegative(),
  skippedFiles: z.array(
    z.strictObject({ relativePath: z.string(), reason: z.string() }),
  ),
  errors: z.array(
    z.strictObject({ relativePath: z.string(), message: z.string() }),
  ),
});
export type LibraryScanSummary = z.infer<typeof LibraryScanSummarySchema>;

export const CollectorActivationResultSchema = z.strictObject({
  collectionStartedAt: z.iso.datetime(),
  version: z.int().nonnegative(),
});

export const PlaybackCollectorStatusSchema = z.strictObject({
  active: z.boolean(),
  collectionStartedAt: z.iso.datetime().nullable(),
  observedAt: z.iso.datetime().nullable(),
  /** Any gap holds every lost-interest removal. */
  gap: z.enum(["stale", "rejected", "resumed"]).nullable(),
  /** Null without a hold, or while a stale collector makes its end unknown. */
  heldUntil: z.iso.datetime().nullable(),
  rejectedAt: z.iso.datetime().nullable(),
  rejectedSessions: z.int().nonnegative(),
  version: z.int().nonnegative(),
});
export type PlaybackCollectorStatus = z.infer<
  typeof PlaybackCollectorStatusSchema
>;

export const SystemOverviewSchema = z.strictObject({
  runtime: RuntimeStateSchema,
  capacity: CapacityViewSchema,
  activeDownloadCount: z.int().nonnegative(),
  openIssueCount: z.int().nonnegative(),
  playbackCollector: PlaybackCollectorStatusSchema,
  retentionPolicy: StaleLibraryRulesViewSchema,
});
export type SystemOverview = z.infer<typeof SystemOverviewSchema>;
