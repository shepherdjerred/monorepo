import { MediaAuth } from "#application/media-auth.ts";
import { CredentialCipher } from "#application/security.ts";
import { createLibraryScanner } from "#automation/library-scan/run.ts";
import {
  MEDIA_GATE_FRESH_SNAPSHOT_MAX_AGE_MS,
  createGates,
} from "#automation/network/bootstrap.ts";
import { createOutboxActivities } from "#automation/store.ts";
import { createMediaWorkflowStarter } from "#automation/temporal-client.ts";
import { ArtworkDiskCache } from "#infrastructure/artwork/cache.ts";
import { ArtworkProxy } from "#infrastructure/artwork/proxy.ts";
import { ArtworkTelemetry } from "#infrastructure/artwork/telemetry.ts";
import { PrismaAuthStore } from "#infrastructure/auth-store.ts";
import { TmdbCatalogApplication } from "#infrastructure/catalog.ts";
import {
  type BootstrapSchema,
  mediaBehaviorConfig,
} from "#infrastructure/config.ts";
import { createDatabase } from "#infrastructure/database.ts";
import { DiscordOAuth } from "#infrastructure/discord-auth.ts";
import { PlexPinAuthentication } from "#infrastructure/plex-auth.ts";
import { TmdbImageClient } from "#integrations/tmdb-images.ts";
import { TmdbClient } from "#integrations/tmdb.ts";
import * as errorReporting from "./error-reporting.ts";

export type MediaBootstrap = ReturnType<typeof BootstrapSchema.parse>;

export async function buildMediaCore(bootstrap: MediaBootstrap) {
  const behavior = mediaBehaviorConfig(bootstrap.ENVIRONMENT);
  const database = createDatabase(bootstrap.DATABASE_URL);
  await database.$connect();
  const temporal = createMediaWorkflowStarter({
    address: bootstrap.TEMPORAL_ADDRESS,
    namespace: bootstrap.TEMPORAL_NAMESPACE,
  });
  const outbox = createOutboxActivities(database, temporal.start);
  let dispatching: Promise<void> | null = null;
  async function dispatchCommittedCommands(): Promise<void> {
    try {
      await errorReporting.runWithMediaErrorReporting(
        "dispatch-media-outbox",
        () => outbox.dispatchMediaOutbox(),
      );
    } finally {
      dispatching = null;
    }
  }
  const [
    sessionLifetime,
    keepDays,
    permittedMovieSectionId,
    permittedTvSectionId,
    artworkCacheMaxBytes,
  ] = await Promise.all([
    behavior.get("sessionLifetimeMs"),
    behavior.get("keepDays"),
    behavior.get("permittedMovieSectionId"),
    behavior.get("permittedTvSectionId"),
    behavior.get("artworkCacheMaxBytes"),
  ]);
  const artworkTelemetry = new ArtworkTelemetry(
    errorReporting.logTelemetryEntry,
  );
  const artwork = new ArtworkProxy(
    await ArtworkDiskCache.open(
      bootstrap.MEDIA_ARTWORK_CACHE_DIR,
      artworkCacheMaxBytes.value,
      artworkTelemetry,
    ),
    new TmdbImageClient(),
    artworkTelemetry,
  );
  const cipher = new CredentialCipher(bootstrap.MEDIA_CREDENTIAL_KEY);
  const tmdbCredential =
    bootstrap.TMDB_API_KEY === undefined
      ? {
          kind: "bearer" as const,
          token:
            bootstrap.TMDB_TOKEN ??
            (() => {
              throw new Error("Missing TMDB credential");
            })(),
        }
      : { kind: "api-key" as const, apiKey: bootstrap.TMDB_API_KEY };
  if (
    (bootstrap.DISCORD_CLIENT_ID === undefined) !==
    (bootstrap.DISCORD_CLIENT_SECRET === undefined)
  ) {
    throw new Error(
      "Both Discord OAuth credentials must be configured together",
    );
  }
  const discord =
    bootstrap.DISCORD_CLIENT_ID === undefined ||
    bootstrap.DISCORD_CLIENT_SECRET === undefined
      ? null
      : new DiscordOAuth({
          clientId: bootstrap.DISCORD_CLIENT_ID,
          clientSecret: bootstrap.DISCORD_CLIENT_SECRET,
          redirectUri: new URL(
            "/notifications/discord",
            bootstrap.PUBLIC_ORIGIN,
          ).toString(),
        });
  const serverSections = {
    serverMachineId: bootstrap.PLEX_SERVER_MACHINE_ID,
    sections: {
      movie: permittedMovieSectionId.value,
      series: permittedTvSectionId.value,
    },
  };
  const plexAuthentication = new PlexPinAuthentication({
    serverMachineId: bootstrap.PLEX_SERVER_MACHINE_ID,
    serverUrl: bootstrap.PLEX_SERVER_URL,
    permittedMovieSectionId: permittedMovieSectionId.value,
    permittedTvSectionId: permittedTvSectionId.value,
    applicationName: "Media",
    returnUrl: new URL("/", bootstrap.PUBLIC_ORIGIN).toString(),
  });
  const auth = new MediaAuth(
    new PrismaAuthStore(database),
    plexAuthentication,
    cipher,
    {
      ownerAccountId: bootstrap.PLEX_OWNER_ACCOUNT_ID,
      sessionLifetimeMs: sessionLifetime.value,
    },
  );
  const tmdbClient = new TmdbClient(tmdbCredential);
  const catalogApplication = new TmdbCatalogApplication(
    database,
    tmdbClient,
    serverSections,
  );
  const scanLibrary = createLibraryScanner(database, temporal, tmdbClient);
  const gates = createGates(bootstrap.ENVIRONMENT, {
    freshSnapshotMaxAgeMs: MEDIA_GATE_FRESH_SNAPSHOT_MAX_AGE_MS,
  });
  const requestGates = {
    afterWrite: () => {
      dispatching ??= dispatchCommittedCommands();
      return dispatching;
    },
    requestsEnabled: gates.requests,
    downloadsEnabled: gates.acquisitionStatus,
    onError: errorReporting.logAndReportMediaRequestError,
  };
  return {
    database,
    temporal,
    keepDays: keepDays.value,
    serverSections,
    artwork,
    cipher,
    discord,
    plexAuthentication,
    auth,
    tmdbClient,
    catalogApplication,
    scanLibrary,
    requestGates,
  };
}
