import {
  initFeatureFlags,
  shutdownFeatureFlags,
} from "@shepherdjerred/feature-flags";
import { MediaAuth } from "#application/media-auth.ts";
import { mediaRequestFailure } from "./validation.ts";
import { RequestTelemetry } from "./http/request-telemetry.ts";
import { registerServiceRoutes } from "./http/service-routes.ts";
import { CredentialCipher } from "#application/security.ts";
import { PrismaAuthStore } from "#infrastructure/auth-store.ts";
import { TmdbCatalogApplication } from "#infrastructure/catalog.ts";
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
import { replaceMediaSubtitle } from "#infrastructure/subtitle-replace.ts";
import { DatabaseProviderRegistry } from "#automation/providers.ts";
import { createMediaVariantDecisionClient } from "#automation/variants/decisions.ts";
import { createInteractiveSearchService } from "#infrastructure/interactive-search/service.ts";
import { createMediaIssuesService } from "#infrastructure/issues/service.ts";
import { createCatalogVariantSuggestionsService } from "#infrastructure/variants/catalog-variants.ts";
import { DiscordOAuth } from "#infrastructure/discord-auth.ts";
import { createMediaWorkflowStarter } from "#automation/temporal-client.ts";
import { createLibraryScanner } from "#automation/library-scan/run.ts";
import { createGates } from "#automation/network/bootstrap.ts";
import { createOutboxActivities } from "#automation/store.ts";
import { renderMediaMetrics } from "#infrastructure/metrics.ts";
import { PrismaCapacityAdministration } from "#infrastructure/capacity/service.ts";
import { createSystemAdministration } from "#infrastructure/system/service.ts";
import { PrismaPlexEventIngress } from "#infrastructure/plex-events/ingress.ts";
import { PrismaPlaybackHistory } from "#infrastructure/playback/service.ts";
import {
  importPlexHistoricalViews,
  listPlexHistoricalViews,
} from "#infrastructure/playback/plex-history.ts";
import { createWatchHistoryService } from "#infrastructure/watch-history/service.ts";
import { createOwnerPlexTokenProvider } from "#infrastructure/watch-history/owner-token.ts";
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
import { IDLE_TIMEOUT_SECONDS } from "./idle-timeout.ts";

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
const scanLibrary = createLibraryScanner(database, temporal, tmdbClient);
const plexAdministration = new PrismaPlexAdministration(
  database,
  cipher,
  plexAuthentication,
  {
    serverUrl: bootstrap.PLEX_SERVER_URL,
    serverMachineId: bootstrap.PLEX_SERVER_MACHINE_ID,
  },
);
const media = new PrismaMediaApplication(database, {
  keepDays: keepDays.value,
  serverMachineId: bootstrap.PLEX_SERVER_MACHINE_ID,
  plexAccess: async (sectionType) => {
    const section = await mediaBehaviorConfig(bootstrap.ENVIRONMENT, false).get(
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
  sections: {
    movie: permittedMovieSectionId.value,
    series: permittedTvSectionId.value,
  },
});
const admin = new PrismaAdminApplication(database, cipher);
const providerRegistry = new DatabaseProviderRegistry(database, cipher);
const gates = createGates(bootstrap.ENVIRONMENT);
const requestGates = {
  afterWrite: () => {
    dispatching ??= dispatchCommittedCommands();
    return dispatching;
  },
  requestsEnabled: gates.requests,
  downloadsEnabled: gates.acquisitionStatus,
  onError: (error: Error, requestId: string) => {
    console.error(JSON.stringify(mediaRequestFailure(error, requestId)));
  },
};
const serverSections = {
  serverMachineId: bootstrap.PLEX_SERVER_MACHINE_ID,
  sections: {
    movie: permittedMovieSectionId.value,
    series: permittedTvSectionId.value,
  },
};
const capacityAdmin = new PrismaCapacityAdministration(
  database,
  capacityEnabled,
);
const playbackHistory = new PrismaPlaybackHistory(
  database,
  serverSections,
  () => new Date(),
);
const telemetry = new RequestTelemetry((entry) => {
  console.error(JSON.stringify(entry));
});
const app = createMediaApp({
  telemetry,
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
  playback: playbackHistory,
  watchHistory: createWatchHistoryService({
    db: database,
    serverMachineId: bootstrap.PLEX_SERVER_MACHINE_ID,
    playback: playbackHistory,
    tmdb: tmdbClient,
    plexToken: createOwnerPlexTokenProvider(database, cipher),
  }),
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
  library: new PrismaLibraryApplication(database, serverSections),
  calendar: new PrismaCalendarApplication(database, serverSections),
  removalHistory: new PrismaRemovalHistoryApplication(database, serverSections),
  qualityGuide: new PrismaQualityGuideAdministration(
    database,
    new TrashGuideClient(),
  ),
  notifications: new PrismaNotificationApplication(database, cipher, discord, {
    publicOrigin: bootstrap.PUBLIC_ORIGIN,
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
  capacityAdmin,
  systemAdmin: createSystemAdministration({
    db: database,
    capacityAdmin,
    serverMachineId: bootstrap.PLEX_SERVER_MACHINE_ID,
  }),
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
  subtitleReplace: {
    replaceSubtitle: (actor, mediaId, request, idempotencyKey) =>
      replaceMediaSubtitle(database, actor, {
        mediaId,
        request,
        ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
      }),
  },
  plexAdmin: plexAdministration,
  libraryScan: {
    scan: scanLibrary,
  },
  catalog: catalogApplication,
  variantSuggestions: createCatalogVariantSuggestionsService({
    db: database,
    catalog: catalogApplication,
    providers: providerRegistry,
  }),
  interactiveSearch: createInteractiveSearchService({
    db: database,
    cipher,
    providers: providerRegistry,
    decisionClient: createMediaVariantDecisionClient(),
  }),
  issues: createMediaIssuesService(database),
  publicOrigin: bootstrap.PUBLIC_ORIGIN,
  ...requestGates,
});
telemetry.register(app.routes);
registerServiceRoutes(app, {
  pingDatabase: () => database.$queryRaw`SELECT 1`,
  metrics: async () =>
    (await renderMediaMetrics(database, await capacityEnabled())) +
    artwork.metrics() +
    telemetry.render(),
});
async function capacityEnabled() {
  const result = await mediaBehaviorConfig(bootstrap.ENVIRONMENT, false).get(
    "capacityObservationEnabled",
  );
  return result.value;
}
mountMediaClient(app, "./dist");
const server = Bun.serve({
  hostname: bootstrap.HOST,
  port: bootstrap.PORT,
  idleTimeout: IDLE_TIMEOUT_SECONDS,
  fetch: app.fetch,
});
void catalogApplication.warmDiscoverFeeds();
const operatorServer =
  bootstrap.MEDIA_OPERATOR_TOKEN_REVIEW === undefined
    ? undefined
    : Bun.serve({
        hostname: "127.0.0.1",
        port: 7353,
        idleTimeout: IDLE_TIMEOUT_SECONDS,
        fetch: createOperatorApp({
          ...requestGates,
          review: createOperatorTokenReviewer(),
          service: createMediaOperator(database, {
            ownerAccountId: bootstrap.PLEX_OWNER_ACCOUNT_ID,
            cipher,
            plex: plexAuthentication,
            media,
            scanLibrary,
          }),
        }).fetch,
      });
const stop = async () => {
  await Promise.all([server.stop(), operatorServer?.stop()]);
  await temporal.close();
  await database.$disconnect();
  await shutdownFeatureFlags();
};
process.on("SIGTERM", () => void stop());
process.on("SIGINT", () => void stop());
