import {
  initFeatureFlags,
  shutdownFeatureFlags,
} from "@shepherdjerred/feature-flags";
import { MediaAuth } from "#application/media-auth.ts";
import { mediaRequestFailure } from "./validation.ts";
import { CredentialCipher } from "#application/security.ts";
import { PrismaAuthStore } from "#infrastructure/auth-store.ts";
import { TmdbCatalogApplication } from "#infrastructure/catalog.ts";
import { PrismaExternalLibraryRegistration } from "#infrastructure/external-library/registration/service.ts";
import { createExternalEditionCorrection } from "#infrastructure/external-library/edition/correction.ts";
import { PrismaExternalEditionStore } from "#infrastructure/external-library/edition/records.ts";
import {
  BootstrapSchema,
  mediaBehaviorConfig,
} from "#infrastructure/config.ts";
import { createDatabase } from "#infrastructure/database.ts";
import { PrismaMediaApplication } from "#infrastructure/media-service.ts";
import { PlexPinAuthentication } from "#infrastructure/plex-auth.ts";
import { TmdbClient } from "#integrations/tmdb.ts";
import { TmdbImageClient } from "#integrations/tmdb-images.ts";
import { ArtworkDiskCache } from "#infrastructure/artwork/cache.ts";
import { ArtworkProxy } from "#infrastructure/artwork/proxy.ts";
import { ArtworkTelemetry } from "#infrastructure/artwork/telemetry.ts";
import { createMediaApp } from "./app.ts";
import { mountMediaClient } from "./static/client.ts";
import { PrismaNotificationApplication } from "#infrastructure/notification-service.ts";
import { PrismaAdminApplication } from "#infrastructure/admin-service.ts";
import { PrismaPlexAdministration } from "#infrastructure/plex-admin.ts";
import { PrismaNumberingAdministration } from "#infrastructure/numbering-admin.ts";
import { PrismaMigrationAdministration } from "#migration/persistence.ts";
import { PrismaMediaHandoff } from "#infrastructure/handoff/service.ts";
import { PrismaNativeRecovery } from "#infrastructure/native-recovery/service.ts";
import { PrismaMovieSubtitleReplacements } from "#infrastructure/movie-editions/subtitle-replacement/service.ts";
import { PrismaMovieRollbackCommandsV1 } from "#infrastructure/movie-editions/rollback/manual/manual-command.ts";
import { PrismaRecovery } from "#infrastructure/recovery/service.ts";
import { PrismaMovieHistoryReviews } from "#infrastructure/movie-editions/history-review/service.ts";
import { PrismaLegacyRequesterBindings } from "#infrastructure/recovery/legacy-claims/service.ts";
import { MigrationCatalogDiscovery } from "#migration/catalog-discovery.ts";
import { PrismaPlexExclusionAdministration } from "#infrastructure/plex-exclusion-service.ts";
import { DiscordOAuth } from "#infrastructure/discord-auth.ts";
import { createMediaWorkflowStarter } from "#automation/temporal-client.ts";
import { createGates } from "#automation/network/bootstrap.ts";
import { createOutboxActivities } from "#automation/store.ts";
import { renderMediaMetrics } from "#infrastructure/metrics.ts";
import { PrismaCapacityAdministration } from "#infrastructure/capacity/service.ts";
import { PrismaPlexEventIngress } from "#infrastructure/plex-events/ingress.ts";
import { PrismaPlaybackHistory } from "#infrastructure/playback/service.ts";
import {
  importPlexHistoricalViews,
  listPlexHistoricalViews,
} from "#infrastructure/playback/plex-history.ts";
import { playbackHandoffReady } from "#infrastructure/playback/handoff.ts";
import { PrismaCalendarApplication } from "#infrastructure/library/views/calendar.ts";
import { PrismaRemovalHistoryApplication } from "#infrastructure/library/views/removals.ts";
import { PrismaLibraryApplication } from "#infrastructure/library/views/library.ts";
import { RequestInterestCommands } from "#infrastructure/request-interest/commands.ts";
import { listRequestInterests } from "#infrastructure/request-interest/read.ts";
import { getRequestInterestProgress } from "#infrastructure/request-interest/progress.ts";
import { PrismaQualityGuideAdministration } from "#infrastructure/quality-guide/service.ts";
import { TrashGuideClient } from "#integrations/trash-guide/client.ts";
import { createOperatorTokenReviewer } from "#integrations/operator/token-review.ts";
import { createMediaOperator } from "#infrastructure/operator/service.ts";
import { createOperatorApp } from "./operator/app.ts";

const bootstrap = BootstrapSchema.parse(Bun.env);
await initFeatureFlags();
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
    await outbox.dispatchMediaOutbox();
  } finally {
    dispatching = null;
  }
}
const sessionLifetime = await behavior.get("sessionLifetimeMs");
const keepDays = await behavior.get("keepDays");
const permittedMovieSectionId = await behavior.get("permittedMovieSectionId");
const permittedTvSectionId = await behavior.get("permittedTvSectionId");
const artworkCacheMaxBytes = await behavior.get("artworkCacheMaxBytes");
const artworkTelemetry = new ArtworkTelemetry((entry) => {
  console.error(JSON.stringify(entry));
});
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
)
  throw new Error("Both Discord OAuth credentials must be configured together");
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
const catalogApplication = new TmdbCatalogApplication(database, tmdbClient, {
  serverMachineId: bootstrap.PLEX_SERVER_MACHINE_ID,
  sections: {
    movie: permittedMovieSectionId.value,
    series: permittedTvSectionId.value,
  },
});
const plexAdministration = new PrismaPlexAdministration(
  database,
  cipher,
  plexAuthentication,
  {
    serverUrl: bootstrap.PLEX_SERVER_URL,
    serverMachineId: bootstrap.PLEX_SERVER_MACHINE_ID,
  },
);
async function movieAccess() {
  const section = await mediaBehaviorConfig(bootstrap.ENVIRONMENT, true).get(
    "permittedMovieSectionId",
  );
  return {
    serverMachineId: bootstrap.PLEX_SERVER_MACHINE_ID,
    movieSectionId: section.value,
  };
}
const movieSubtitleReplacements = new PrismaMovieSubtitleReplacements(
  database,
  {
    keepDays: keepDays.value,
    serverMachineId: bootstrap.PLEX_SERVER_MACHINE_ID,
    movieAccess,
  },
  temporal.describe,
);
const media = new PrismaMediaApplication(database, {
  keepDays: keepDays.value,
  serverMachineId: bootstrap.PLEX_SERVER_MACHINE_ID,
  movieAccess,
  plexAccess: async (sectionType) => {
    const section = await mediaBehaviorConfig(bootstrap.ENVIRONMENT, true).get(
      sectionType === "movie"
        ? "permittedMovieSectionId"
        : "permittedTvSectionId",
    );
    return {
      serverMachineId: bootstrap.PLEX_SERVER_MACHINE_ID,
      sectionId: section.value,
      sectionType,
    };
  },
  visibilitySections: {
    movie: permittedMovieSectionId.value,
    series: permittedTvSectionId.value,
  },
});
const requestInterestCommands = new RequestInterestCommands(database, {
  keepDays: keepDays.value,
  serverMachineId: bootstrap.PLEX_SERVER_MACHINE_ID,
  movieAccess,
  sections: {
    movie: permittedMovieSectionId.value,
    series: permittedTvSectionId.value,
  },
});
const admin = new PrismaAdminApplication(database, cipher);
const requestGates = {
  afterWrite: () => {
    dispatching ??= dispatchCommittedCommands();
    return dispatching;
  },
  requestsEnabled: createGates(bootstrap.ENVIRONMENT).requests,
  onError: (error: Error, requestId: string) => {
    console.error(JSON.stringify(mediaRequestFailure(error, requestId)));
  },
};
const app = createMediaApp({
  auth,
  media,
  requestInterests: {
    list: (actor, cursor, include) =>
      listRequestInterests(database, actor, cursor, include),
    progress: (actor, requestId) =>
      getRequestInterestProgress(database, actor, requestId),
    execute: (actor, key, input) =>
      requestInterestCommands.execute(actor, key, input),
    libraryPolicy: (actor, key, input) =>
      requestInterestCommands.libraryPolicy(actor, key, input),
  },
  playback: new PrismaPlaybackHistory(
    database,
    {
      serverMachineId: bootstrap.PLEX_SERVER_MACHINE_ID,
      sections: {
        movie: permittedMovieSectionId.value,
        series: permittedTvSectionId.value,
      },
    },
    () => new Date(),
    playbackHandoffReady(database, (actor) =>
      plexAdministration.libraryClient(actor),
    ),
  ),
  plexHistory: {
    list: (actor, query) =>
      listPlexHistoricalViews(
        database,
        actor,
        bootstrap.PLEX_SERVER_MACHINE_ID,
        query,
      ),
    import: (actor, input) =>
      importPlexHistoricalViews(
        database,
        actor,
        bootstrap.PLEX_SERVER_MACHINE_ID,
        input,
      ),
  },
  artwork,
  library: new PrismaLibraryApplication(database, {
    serverMachineId: bootstrap.PLEX_SERVER_MACHINE_ID,
    sections: {
      movie: permittedMovieSectionId.value,
      series: permittedTvSectionId.value,
    },
  }),
  calendar: new PrismaCalendarApplication(database, {
    serverMachineId: bootstrap.PLEX_SERVER_MACHINE_ID,
    sections: {
      movie: permittedMovieSectionId.value,
      series: permittedTvSectionId.value,
    },
  }),
  removalHistory: new PrismaRemovalHistoryApplication(database, {
    serverMachineId: bootstrap.PLEX_SERVER_MACHINE_ID,
    sections: {
      movie: permittedMovieSectionId.value,
      series: permittedTvSectionId.value,
    },
  }),
  qualityGuide: new PrismaQualityGuideAdministration(
    database,
    new TrashGuideClient(),
  ),
  movieLifecycle: media,
  notifications: new PrismaNotificationApplication(database, cipher, discord, {
    publicOrigin: bootstrap.PUBLIC_ORIGIN,
    movieAccess,
    plexAccess: async (sectionType) => {
      const section = await mediaBehaviorConfig(
        bootstrap.ENVIRONMENT,
        true,
      ).get(
        sectionType === "movie"
          ? "permittedMovieSectionId"
          : "permittedTvSectionId",
      );
      return {
        serverMachineId: bootstrap.PLEX_SERVER_MACHINE_ID,
        sectionId: section.value,
        sectionType,
      };
    },
    discordEnabled: async () => {
      const flag = await mediaBehaviorConfig(bootstrap.ENVIRONMENT, true).get(
        "personalDiscordEnabled",
      );
      return flag.value;
    },
  }),
  admin,
  capacityAdmin: new PrismaCapacityAdministration(database, capacityEnabled),
  plexEvents: {
    ingress: new PrismaPlexEventIngress(database, {
      serverMachineId: bootstrap.PLEX_SERVER_MACHINE_ID,
      permittedSections: async () => {
        const current = mediaBehaviorConfig(bootstrap.ENVIRONMENT, true);
        const movie = await current.get("permittedMovieSectionId");
        const series = await current.get("permittedTvSectionId");
        return {
          movie: movie.value,
          series: series.value,
        };
      },
    }),
    enabled: async () => {
      const result = await mediaBehaviorConfig(bootstrap.ENVIRONMENT, true).get(
        "plexEventHintsEnabled",
      );
      return result.value;
    },
    secret: bootstrap.PLEX_WEBHOOK_SECRET,
  },
  numberingAdmin: new PrismaNumberingAdministration(database, tmdbClient),
  handoffAdmin: new PrismaMediaHandoff(database),
  movieHistory: new PrismaMovieHistoryReviews(
    database,
    {
      keepDays: keepDays.value,
      serverMachineId: bootstrap.PLEX_SERVER_MACHINE_ID,
      movieAccess,
    },
    {
      refreshManaged: (actor, userId) =>
        plexAdministration.refreshProfileAccess(actor, userId),
    },
  ),
  nativeRecoveryAdmin: new PrismaNativeRecovery(database, temporal.describe),
  subtitleReplacements: movieSubtitleReplacements.review,
  movieSubtitleReplacements,
  movieRollback: new PrismaMovieRollbackCommandsV1(
    database,
    {
      keepDays: keepDays.value,
      serverMachineId: bootstrap.PLEX_SERVER_MACHINE_ID,
      movieAccess,
    },
    temporal.describe,
  ),
  recoveryAdmin: new PrismaRecovery(
    database,
    bootstrap.PLEX_SERVER_MACHINE_ID,
    (actor, userId) => plexAdministration.refreshProfileAccess(actor, userId),
  ),
  legacyRequesterBindings: new PrismaLegacyRequesterBindings(
    database,
    bootstrap.PLEX_SERVER_MACHINE_ID,
  ),
  migrationAdmin: new PrismaMigrationAdministration(
    database,
    new MigrationCatalogDiscovery(database, tmdbClient, catalogApplication),
    {
      keepDays: keepDays.value,
      serverMachineId: bootstrap.PLEX_SERVER_MACHINE_ID,
      movieAccess,
      sections: {
        movie: permittedMovieSectionId.value,
        series: permittedTvSectionId.value,
      },
    },
  ),
  plexExclusionAdmin: new PrismaPlexExclusionAdministration(
    database,
    temporal.describe,
  ),
  plexAdmin: plexAdministration,
  externalLibrary: {
    registration: new PrismaExternalLibraryRegistration(database, {
      serverMachineId: bootstrap.PLEX_SERVER_MACHINE_ID,
      ownerClient: (actor) => plexAdministration.libraryClient(actor),
      sections: async () => {
        const config = mediaBehaviorConfig(bootstrap.ENVIRONMENT, true);
        const [movie, series] = await Promise.all([
          config.get("permittedMovieSectionId"),
          config.get("permittedTvSectionId"),
        ]);
        return { movie: movie.value, series: series.value };
      },
    }),
    edition: async (actor) =>
      createExternalEditionCorrection({
        plex: await plexAdministration.libraryClient(actor),
        store: new PrismaExternalEditionStore(database),
        expectedServerMachineId: bootstrap.PLEX_SERVER_MACHINE_ID,
        permittedMovieSection: async () => {
          const section = await mediaBehaviorConfig(
            bootstrap.ENVIRONMENT,
            true,
          ).get("permittedMovieSectionId");
          return section.value;
        },
      }),
  },
  catalog: catalogApplication,
  publicOrigin: bootstrap.PUBLIC_ORIGIN,
  ...requestGates,
});
app.get("/readyz", async (c) => {
  try {
    await database.$queryRaw`SELECT 1`;
    return c.json({ status: "ready" });
  } catch {
    return c.json({ status: "unavailable", dependency: "database" }, 503);
  }
});
app.get("/metrics", async (c) => {
  c.header("Content-Type", "text/plain; version=0.0.4");
  return c.body(
    (await renderMediaMetrics(database, await capacityEnabled())) +
      artwork.metrics(),
  );
});
async function capacityEnabled() {
  const result = await mediaBehaviorConfig(bootstrap.ENVIRONMENT, true).get(
    "capacityObservationEnabled",
  );
  return result.value;
}
mountMediaClient(app, "./dist");
const server = Bun.serve({
  hostname: bootstrap.HOST,
  port: bootstrap.PORT,
  fetch: app.fetch,
});
const operatorServer =
  bootstrap.MEDIA_OPERATOR_TOKEN_REVIEW === undefined
    ? undefined
    : Bun.serve({
        hostname: "127.0.0.1",
        port: 7353,
        fetch: createOperatorApp({
          ...requestGates,
          review: createOperatorTokenReviewer(),
          service: createMediaOperator(database, {
            ownerAccountId: bootstrap.PLEX_OWNER_ACCOUNT_ID,
            cipher,
            plex: plexAuthentication,
            admin,
            media,
          }),
        }).fetch,
      });
const stop = async () => {
  await Promise.all([server.stop(), operatorServer?.stop()]);
  await temporal.close();
  await database.$disconnect();
  await shutdownFeatureFlags();
};
process.on("SIGTERM", () => {
  void stop();
});
process.on("SIGINT", () => {
  void stop();
});
