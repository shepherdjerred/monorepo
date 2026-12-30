import { z } from "zod";
import { mediaBehaviorConfig } from "#infrastructure/config.ts";

export const CommonBootstrapSchema = z.object({
  DATABASE_URL: z.url(),
  ENVIRONMENT: z.string().default("production"),
});
export const NetworkBootstrapSchema = CommonBootstrapSchema.extend({
  MEDIA_CREDENTIAL_KEY: z.string().min(1),
  PLEX_SERVER_URL: z.url(),
  PLEX_SERVER_TOKEN: z.string().min(1),
  PLEX_SERVER_MACHINE_ID: z.string().min(1),
  QBITTORRENT_URL: z.url(),
  QBITTORRENT_USERNAME: z.string().min(1),
  QBITTORRENT_PASSWORD: z.string().min(1),
  QBITTORRENT_DOWNLOAD_ROOT: z.literal("/downloads"),
  PUBLIC_ORIGIN: z.url(),
  TMDB_API_KEY: z.string().min(1).optional(),
  TMDB_TOKEN: z.string().min(1).optional(),
}).refine(
  (value) =>
    (value.TMDB_API_KEY === undefined) !== (value.TMDB_TOKEN === undefined),
  "Exactly one TMDB credential is required",
);
/** Sonarr, Radarr and Maintainerr, until they are retired. */
export const LegacyAppsBootstrapSchema = z.object({
  SONARR_URL: z.url(),
  SONARR_API_KEY: z.string().min(1),
  RADARR_URL: z.url(),
  RADARR_API_KEY: z.string().min(1),
  MAINTAINERR_URL: z.url(),
});
export const FilesBootstrapSchema = CommonBootstrapSchema.extend({
  PLEX_SERVER_MACHINE_ID: z.string().min(1),
  MEDIA_FILE_WORKER_POD_UID: z.string().min(1),
  MEDIA_MOVIES_DOWNLOAD_ROOT: z.string().min(1),
  MEDIA_MOVIES_LIBRARY_ROOT: z.string().min(1),
  MEDIA_MOVIES_CONTROL_ROOT: z.string().min(1),
  MEDIA_TV_DOWNLOAD_ROOT: z.string().min(1),
  MEDIA_TV_LIBRARY_ROOT: z.string().min(1),
  MEDIA_TV_CONTROL_ROOT: z.string().min(1),
});

/**
 * Bounds sequential fresh-snapshot authority checks in live Media runtimes so
 * rapid page loops or request bursts share a snapshot verified within 5s while
 * still failing closed on Flags outage or kill-switch flip.
 */
export const MEDIA_GATE_FRESH_SNAPSHOT_MAX_AGE_MS = 5000;

export function createGates(
  stage: string,
  options?: { readonly freshSnapshotMaxAgeMs?: number },
) {
  const read = async (
    key:
      | "requestsEnabled"
      | "acquisitionEnabled"
      | "legacyHandoverEnabled"
      | "subtitleMaintenanceEnabled"
      | "capacityObservationEnabled"
      | "sourceCleanupEnabled"
      | "quarantineEnabled"
      | "purgeEnabled",
    requireFreshSnapshot = true,
  ) => {
    // The source shares its freshness check for its lifetime. Scope it to one decision.
    const result = await mediaBehaviorConfig(
      stage,
      requireFreshSnapshot,
      requireFreshSnapshot ? options?.freshSnapshotMaxAgeMs : undefined,
    ).get(key);
    return result.source === "flag" && result.value;
  };
  return {
    requests: () => read("requestsEnabled"),
    acquisition: () => read("acquisitionEnabled"),
    /** Cached background-polled snapshot for read-only UI status checks. */
    acquisitionStatus: () => read("acquisitionEnabled", false),
    legacyHandover: () => read("legacyHandoverEnabled"),
    subtitleMaintenance: () => read("subtitleMaintenanceEnabled"),
    capacityObservation: () => read("capacityObservationEnabled"),
    sourceCleanup: () => read("sourceCleanupEnabled"),
    quarantine: () => read("quarantineEnabled"),
    /** Cached background-polled snapshot for non-destructive sweep filtering. */
    quarantineStatus: () => read("quarantineEnabled", false),
    purge: () => read("purgeEnabled"),
    /** Cached background-polled snapshot for non-destructive sweep filtering. */
    purgeStatus: () => read("purgeEnabled", false),
  };
}

export const DeliveryBootstrapSchema = z
  .object({
    TEMPORAL_ADDRESS: z.string().min(1),
    TEMPORAL_NAMESPACE: z.string().min(1),
    MAIL_API_URL: z.url().optional(),
    MAIL_API_TOKEN: z.string().min(1).optional(),
    DISCORD_BOT_TOKEN: z.string().min(1).optional(),
  })
  .refine(
    (value) =>
      (value.MAIL_API_URL === undefined) ===
      (value.MAIL_API_TOKEN === undefined),
    { error: "Both Mail bootstrap credentials must be supplied together" },
  );
