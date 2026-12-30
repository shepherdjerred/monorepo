import path from "node:path";
import {
  initFeatureFlags,
  shutdownFeatureFlags,
} from "@shepherdjerred/feature-flags";
import { DatabaseProviderRegistry } from "#automation/providers.ts";
import { MEDIA_GATE_FRESH_SNAPSHOT_MAX_AGE_MS } from "#automation/network/bootstrap.ts";
import { createMediaVariantDecisionClient } from "#automation/variants/decisions.ts";
import { PrismaAdminApplication } from "#infrastructure/admin-service.ts";
import { PrismaCapacityAdministration } from "#infrastructure/capacity/service.ts";
import {
  BootstrapSchema,
  mediaBehaviorConfig,
} from "#infrastructure/config.ts";
import { createInteractiveSearchService } from "#infrastructure/interactive-search/service.ts";
import { createMediaIssuesService } from "#infrastructure/issues/service.ts";
import { createMediaSupportAdapter } from "#infrastructure/issues/support-adapter.ts";
import { createMediaSupportReporter } from "#infrastructure/issues/support-reporter.ts";
import { PrismaCalendarApplication } from "#infrastructure/library/views/calendar.ts";
import { PrismaLibraryApplication } from "#infrastructure/library/views/library.ts";
import { PrismaRemovalHistoryApplication } from "#infrastructure/library/views/removals.ts";
import { PrismaMediaApplication } from "#infrastructure/media-service.ts";
import { renderMediaMetrics } from "#infrastructure/metrics.ts";
import { PrismaNotificationApplication } from "#infrastructure/notification-service.ts";
import { PrismaNumberingAdministration } from "#infrastructure/numbering-admin.ts";
import { createMediaOperator } from "#infrastructure/operator/service.ts";
import {
  importPlexHistoricalViews,
  listPlexHistoricalViews,
} from "#infrastructure/playback/plex-history.ts";
import { PrismaPlaybackHistory } from "#infrastructure/playback/service.ts";
import { PrismaPlexAdministration } from "#infrastructure/plex-admin.ts";
import { PrismaPlexEventIngress } from "#infrastructure/plex-events/ingress.ts";
import { PrismaQualityGuideAdministration } from "#infrastructure/quality-guide/service.ts";
import { RequestInterestCommands } from "#infrastructure/request-interest/commands.ts";
import { getRequestInterestProgress } from "#infrastructure/request-interest/progress.ts";
import { listRequestInterests } from "#infrastructure/request-interest/read.ts";
import { replaceMediaSubtitle } from "#infrastructure/subtitle-replace.ts";
import { createSystemAdministration } from "#infrastructure/system/service.ts";
import { createCatalogVariantSuggestionsService } from "#infrastructure/variants/catalog-variants.ts";
import { createOwnerPlexTokenProvider } from "#infrastructure/watch-history/owner-token.ts";
import { createWatchHistoryService } from "#infrastructure/watch-history/service.ts";
import { createOperatorTokenReviewer } from "#integrations/operator/token-review.ts";
import { TrashGuideClient } from "#integrations/trash-guide/client.ts";
import { createMediaApp } from "./app.ts";
import { buildMediaCore, type MediaBootstrap } from "./bootstrap-core.ts";
import * as errorReporting from "./error-reporting.ts";
import { RequestTelemetry } from "./http/request-telemetry.ts";
import { serveMediaHttp } from "./http/service-routes.ts";
import { IDLE_TIMEOUT_SECONDS } from "./idle-timeout.ts";
import { createOperatorApp } from "./operator/app.ts";

type MediaCore = Awaited<ReturnType<typeof buildMediaCore>>;

function mediaSupportDependencies(
  database: MediaCore["database"],
  bootstrap: MediaBootstrap,
) {
  const { MEDIA_SUPPORT_URL: url, MEDIA_SUPPORT_TOKEN: token } = bootstrap;
  if (url === undefined || token === undefined) return {};
  return {
    supportIssues: createMediaSupportReporter(
      database,
      createMediaSupportAdapter({
        url,
        token,
        environment: bootstrap.ENVIRONMENT === "production" ? "prod" : "beta",
        timeoutMs: 5000,
      }),
      bootstrap.PUBLIC_ORIGIN,
    ),
  };
}

function startHttpListeners(input: {
  bootstrap: MediaBootstrap;
  core: MediaCore;
  media: PrismaMediaApplication;
  app: ReturnType<typeof createMediaApp>;
  telemetry: RequestTelemetry;
  capacityEnabled: () => Promise<boolean>;
}): void {
  const { bootstrap, core, media, app, telemetry, capacityEnabled } = input;
  const configuredClientRoot = Bun.env["MEDIA_CLIENT_ROOT"]?.trim();
  const clientRoot =
    configuredClientRoot !== undefined && configuredClientRoot.length > 0
      ? path.resolve(configuredClientRoot)
      : path.resolve(import.meta.dir, "../../dist");
  const http = serveMediaHttp({
    app,
    hostname: bootstrap.HOST,
    port: bootstrap.PORT,
    metricsPort: bootstrap.METRICS_PORT,
    pingDatabase: () => core.database.$queryRaw`SELECT 1`,
    clientRoot,
    metrics: async () =>
      (await renderMediaMetrics(core.database, await capacityEnabled())) +
      core.artwork.metrics() +
      telemetry.render(),
  });
  void core.catalogApplication.warmDiscoverFeeds();
  const operatorServer =
    bootstrap.MEDIA_OPERATOR_TOKEN_REVIEW === undefined
      ? undefined
      : Bun.serve({
          hostname: "127.0.0.1",
          port: 7353,
          idleTimeout: IDLE_TIMEOUT_SECONDS,
          fetch: createOperatorApp({
            ...core.requestGates,
            review: createOperatorTokenReviewer(),
            service: createMediaOperator(core.database, {
              ownerAccountId: bootstrap.PLEX_OWNER_ACCOUNT_ID,
              cipher: core.cipher,
              plex: core.plexAuthentication,
              media,
              scanLibrary: core.scanLibrary,
            }),
          }).fetch,
        });
  errorReporting.registerMediaShutdown(
    () => Promise.all([http.stop(), operatorServer?.stop()]),
    () =>
      Promise.all([
        core.temporal.close(),
        core.database.$disconnect(),
        shutdownFeatureFlags(),
      ]),
  );
}

export async function startMediaServer(): Promise<void> {
  errorReporting.initMediaErrorReporting(Bun.env);
  const bootstrap = BootstrapSchema.parse(Bun.env);
  await initFeatureFlags();
  const core = await buildMediaCore(bootstrap);
  const {
    database,
    keepDays,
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
  } = core;

  const capacityEnabled = async () => {
    const result = await mediaBehaviorConfig(bootstrap.ENVIRONMENT, false).get(
      "capacityObservationEnabled",
    );
    return result.value;
  };
  const plexAccess = async (sectionType: "movie" | "show") => {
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
  };
  const media = new PrismaMediaApplication(database, {
    keepDays,
    serverMachineId: bootstrap.PLEX_SERVER_MACHINE_ID,
    plexAccess,
    visibilitySections: serverSections.sections,
  });
  const requestInterestCommands = new RequestInterestCommands(database, {
    keepDays,
    ...serverSections,
  });
  const providerRegistry = new DatabaseProviderRegistry(database, cipher);
  const capacityAdmin = new PrismaCapacityAdministration(
    database,
    capacityEnabled,
  );
  const playbackHistory = new PrismaPlaybackHistory(
    database,
    serverSections,
    () => new Date(),
  );
  const telemetry = new RequestTelemetry(errorReporting.logTelemetryEntry);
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
    removalHistory: new PrismaRemovalHistoryApplication(
      database,
      serverSections,
    ),
    qualityGuide: new PrismaQualityGuideAdministration(
      database,
      new TrashGuideClient(),
    ),
    notifications: new PrismaNotificationApplication(
      database,
      cipher,
      discord,
      {
        publicOrigin: bootstrap.PUBLIC_ORIGIN,
        plexAccess,
        discordEnabled: async () => {
          const flag = await mediaBehaviorConfig(
            bootstrap.ENVIRONMENT,
            true,
            MEDIA_GATE_FRESH_SNAPSHOT_MAX_AGE_MS,
          ).get("personalDiscordEnabled");
          return flag.value;
        },
      },
    ),
    admin: new PrismaAdminApplication(database, cipher),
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
          const current = mediaBehaviorConfig(bootstrap.ENVIRONMENT, false);
          const movie = await current.get("permittedMovieSectionId");
          const series = await current.get("permittedTvSectionId");
          return { movie: movie.value, series: series.value };
        },
      }),
      enabled: () => Promise.resolve(false),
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
    plexAdmin: new PrismaPlexAdministration(
      database,
      cipher,
      plexAuthentication,
      {
        serverUrl: bootstrap.PLEX_SERVER_URL,
        serverMachineId: bootstrap.PLEX_SERVER_MACHINE_ID,
      },
    ),
    libraryScan: { scan: scanLibrary },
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
    ...mediaSupportDependencies(database, bootstrap),
    publicOrigin: bootstrap.PUBLIC_ORIGIN,
    ...requestGates,
  });
  telemetry.register(app.routes);
  startHttpListeners({
    bootstrap,
    core,
    media,
    app,
    telemetry,
    capacityEnabled,
  });
}
