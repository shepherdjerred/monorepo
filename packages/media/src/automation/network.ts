import {
  CommonBootstrapSchema,
  NetworkBootstrapSchema,
  FilesBootstrapSchema,
  DeliveryBootstrapSchema,
  createGates,
} from "./network/bootstrap.ts";
import { createPlexRuntimeFacets } from "./network/plex-facets.ts";
import {
  capturePublicationExecution,
  type PublicationExecution,
} from "./publication-proof/invocation.ts";
import { z } from "zod";
import { createDatabase } from "#infrastructure/database.ts";
import { CredentialCipher } from "#application/security.ts";
import { createRequesterAccessRefresh } from "./network/requester-access.ts";
import { mediaBehaviorConfig } from "#infrastructure/config.ts";
import { PlexClient } from "#integrations/plex.ts";
import { PlexPlaybackClient } from "#integrations/plex-playback.ts";
import { PrismaPlaybackCollector } from "#infrastructure/playback/collector.ts";
import { createRequestInterestReconciler } from "./request-interests.ts";
import { createLibraryMaintenanceFacets } from "./network/library-maintenance.ts";
import { presentationActivities } from "./plex-presentation/activities.ts";
import { QbittorrentClient } from "#integrations/qbittorrent.ts";
import {
  PlexAccessSchema,
  type PlexExecution,
} from "#shared/plex-events/contract.ts";
import { SearchPageCache } from "./provider-search/page-cache.ts";
import { DatabaseProviderRegistry } from "./providers.ts";
import { createCatalogCoverageFacet } from "./reconciliation/library-series.ts";
import { TmdbClient } from "#integrations/tmdb.ts";
import type { MediaAutomationContext } from "./context.ts";
import { createMediaFileActivities } from "./files/activities.ts";
import { createLinkCheckFacet } from "./loud-failures/links.ts";
import { createWritableCheck } from "./loud-failures/writable.ts";
import { createLegacyHandoverFacet } from "./legacy-handover/facet.ts";
import { createLibraryScanFacet } from "#automation/library-scan/run.ts";
import { collectLibraryDiskFiles } from "./library-scan.ts";
import { createRetentionActivities } from "./retention.ts";
import { createNotificationActivities } from "./notifications.ts";
import { createNotificationTransport } from "#integrations/notification-transport.ts";
import { createNotificationReceiptReader } from "#integrations/notifications/receipts.ts";
import { createMediaWorkflowStarter } from "./temporal-client.ts";
import { createSubtitleActivities } from "./subtitles.ts";
import { createMediaNetworkActivities } from "./network/activities.ts";
import { createSeriesPackFeedFacetV1 } from "./feeds/series-pack/facet.ts";
import { createSeedingNetworkFacet } from "./seeding/facet.ts";
import { createProviderFeedNetworkFacetV1 } from "./feeds/facet.ts";
import { verifyStaticPlexIgnoreMarkers } from "#filesystem/operations-io.ts";
import { runtimeAuthority } from "#infrastructure/runtime/authority.ts";
import { FileGuardError, type FileContext } from "./files/types.ts";
import { createCapacityFileProducer } from "./capacity/files.ts";
import { createPlexEventActivities } from "./plex-events/activities.ts";
import { createMediaPathMapping } from "#filesystem/media-paths.ts";
import {
  createAcquisitionNetworkFacet,
  createAcquisitionFileFacet,
} from "./acquisition-management/facets.ts";
import { createMediaVariantDecisionClient } from "./variants/decisions.ts";

export async function createMediaNetworkContext(
  environment: Record<string, string | undefined>,
  ports: Pick<
    MediaAutomationContext,
    | "startWorkflow"
    | "describeWorkflow"
    | "notify"
    | "reconcileNotification"
    | "sharedAnnouncements"
    | "personalDiscordAvailable"
    | "watchExecution"
    | "plexBindingExecution"
  >,
): Promise<MediaAutomationContext> {
  const config = NetworkBootstrapSchema.parse(environment);
  const db = createDatabase(config.DATABASE_URL);
  await db.$connect();
  const cipher = new CredentialCipher(config.MEDIA_CREDENTIAL_KEY);
  const behavior = mediaBehaviorConfig(config.ENVIRONMENT, true);
  const plexConfig = {
    baseUrl: config.PLEX_SERVER_URL,
    token: config.PLEX_SERVER_TOKEN,
    clientIdentifier: `media-${config.PLEX_SERVER_MACHINE_ID}`,
  };
  return {
    db,
    serverMachineId: config.PLEX_SERVER_MACHINE_ID,
    refreshRequesterAccess: createRequesterAccessRefresh(db, cipher, behavior, {
      serverUrl: config.PLEX_SERVER_URL,
      serverMachineId: config.PLEX_SERVER_MACHINE_ID,
      publicOrigin: config.PUBLIC_ORIGIN,
    }),
    async plexAccess(sectionType) {
      const configured = await behavior.get(
        sectionType === "movie"
          ? "permittedMovieSectionId"
          : "permittedTvSectionId",
      );
      return PlexAccessSchema.parse({
        serverMachineId: config.PLEX_SERVER_MACHINE_ID,
        sectionId: configured.value,
        sectionType,
      });
    },
    async permittedSections() {
      const [movie, series] = await Promise.all([
        behavior.get("permittedMovieSectionId"),
        behavior.get("permittedTvSectionId"),
      ]);
      return { movie: movie.value, series: series.value };
    },
    tmdb: new TmdbClient(
      config.TMDB_API_KEY === undefined
        ? { kind: "bearer", token: z.string().min(1).parse(config.TMDB_TOKEN) }
        : { kind: "api-key", apiKey: config.TMDB_API_KEY },
    ),
    cipher,
    providers: new DatabaseProviderRegistry(db, cipher),
    searchPages: new SearchPageCache(),
    variantDecisions:
      createMediaVariantDecisionClient(environment) ?? undefined,
    plex: new PlexClient(plexConfig),
    userPlex: (token) => new PlexClient({ ...plexConfig, token }),
    qbittorrent: new QbittorrentClient({
      baseUrl: config.QBITTORRENT_URL,
      username: config.QBITTORRENT_USERNAME,
      password: config.QBITTORRENT_PASSWORD,
      category: "media",
    }),
    downloadRoot: config.QBITTORRENT_DOWNLOAD_ROOT,
    gates: createGates(config.ENVIRONMENT),
    publicOrigin: config.PUBLIC_ORIGIN,
    ...ports,
  };
}

export type MediaExecutionContext = Omit<PublicationExecution, "checkpoint"> & {
  checkpoint: (phase: string) => Promise<void>;
};

export async function createMediaFileRuntime(
  environment: Record<string, string | undefined>,
  checkpoint: (phase: string) => Promise<void>,
  publicationExecution: () => MediaExecutionContext,
) {
  const config = FilesBootstrapSchema.parse(environment);
  const db = createDatabase(config.DATABASE_URL);
  await db.$connect();
  const roots = {
    movies: {
      downloads: config.MEDIA_MOVIES_DOWNLOAD_ROOT,
      library: config.MEDIA_MOVIES_LIBRARY_ROOT,
      control: config.MEDIA_MOVIES_CONTROL_ROOT,
      controlPolicy: "plex-excluded" as const,
    },
    tv: {
      downloads: config.MEDIA_TV_DOWNLOAD_ROOT,
      library: config.MEDIA_TV_LIBRARY_ROOT,
      control: config.MEDIA_TV_CONTROL_ROOT,
      controlPolicy: "plex-excluded" as const,
    },
  };
  const behavior = mediaBehaviorConfig(config.ENVIRONMENT, true);
  const fileContext: FileContext = {
    db,
    serverMachineId: config.PLEX_SERVER_MACHINE_ID,
    async plexAccess(sectionType) {
      const configured = await behavior.get(
        sectionType === "movie"
          ? "permittedMovieSectionId"
          : "permittedTvSectionId",
      );
      return PlexAccessSchema.parse({
        serverMachineId: config.PLEX_SERVER_MACHINE_ID,
        sectionId: configured.value,
        sectionType,
      });
    },
    permittedMovieSection: async () => {
      const configured = await behavior.get("permittedMovieSectionId");
      return configured.value;
    },
    roots,
    pathMapping: createMediaPathMapping({
      canonicalRoots: roots,
      workerRoots: roots,
    }),
    checkpoint,
    publicationExecution: () =>
      capturePublicationExecution(publicationExecution, "publication"),
    verifyStorageAuthority: async () => {
      const authority = await runtimeAuthority(db);
      if (!authority.active) throw new FileGuardError("runtime_paused");
    },
    enabled: createGates(config.ENVIRONMENT),
    verifyPlexExclusion: (root) => verifyStaticPlexIgnoreMarkers(root),
  };
  const activities = createMediaFileActivities(fileContext);
  return {
    activities,
    acquisition: createAcquisitionFileFacet(fileContext),
    capacity: {
      sampleMediaCapacity: createCapacityFileProducer({
        db,
        enabled: async () => {
          const flag = await behavior.get("capacityObservationEnabled");
          return flag.value;
        },
        roots: { movies: roots.movies.library, tv: roots.tv.library },
      }),
    },
    linkCheck: createWritableCheck({
      movies: roots.movies.control,
      tv: roots.tv.control,
    }),
    libraryScan: {
      collectMediaLibraryDiskFiles: () =>
        collectLibraryDiskFiles({
          moviesRoot: roots.movies.library,
          tvRoot: roots.tv.library,
        }),
    },
    close: () => db.$disconnect(),
  };
}

export async function createMediaNetworkRuntime(
  environment: Record<string, string | undefined>,
  watchExecution: MediaAutomationContext["watchExecution"],
  executions: {
    plexBinding: () => PlexExecution;
  },
) {
  const { plexBinding: plexBindingExecution } = executions;
  const config = DeliveryBootstrapSchema.parse(environment);
  const temporal = createMediaWorkflowStarter({
    address: config.TEMPORAL_ADDRESS,
    namespace: config.TEMPORAL_NAMESPACE,
  });
  const behavior = mediaBehaviorConfig(
    CommonBootstrapSchema.parse(environment).ENVIRONMENT,
    true,
  );
  const deliveryConfig = async () => {
    const sender = await behavior.get("emailSender");
    return {
      ...(config.MAIL_API_URL === undefined ||
      config.MAIL_API_TOKEN === undefined
        ? {}
        : {
            mail: {
              baseUrl: config.MAIL_API_URL,
              token: config.MAIL_API_TOKEN,
              from: sender.value,
            },
          }),
      ...(config.DISCORD_BOT_TOKEN === undefined
        ? {}
        : { discord: { botToken: config.DISCORD_BOT_TOKEN } }),
    };
  };
  const context = await createMediaNetworkContext(environment, {
    watchExecution,
    plexBindingExecution,
    startWorkflow: temporal.start,
    describeWorkflow: temporal.describe,
    personalDiscordAvailable: async () => {
      const flag = await behavior.get("personalDiscordEnabled");
      return config.DISCORD_BOT_TOKEN !== undefined && flag.value;
    },
    notify: async (message) => {
      const delivery = await deliveryConfig();
      return createNotificationTransport(delivery)(message);
    },
    reconcileNotification: async (input) =>
      createNotificationReceiptReader(await deliveryConfig())(input),
    sharedAnnouncements: async () => {
      const [enabled, upgrades, channelId] = await Promise.all([
        behavior.get("sharedAnnouncementsEnabled"),
        behavior.get("sharedAnnouncementsUpgrades"),
        behavior.get("sharedDiscordChannelId"),
      ]);
      return {
        enabled: enabled.value,
        upgrades: upgrades.value,
        channelId: channelId.value,
        available: config.DISCORD_BOT_TOKEN !== undefined,
      };
    },
  });
  const lifecycle = {
    ...createRetentionActivities(context),
    ...createNotificationActivities(context),
    ...createSubtitleActivities(context),
  };
  const bootstrap = NetworkBootstrapSchema.parse(environment);
  return {
    acquisition: createAcquisitionNetworkFacet(context),
    seeding: createSeedingNetworkFacet(context),
    providerFeed: createProviderFeedNetworkFacetV1(context),
    playback: new PrismaPlaybackCollector(
      context.db,
      new PlexPlaybackClient({
        baseUrl: bootstrap.PLEX_SERVER_URL,
        token: bootstrap.PLEX_SERVER_TOKEN,
        clientIdentifier: `media-playback-${bootstrap.PLEX_SERVER_MACHINE_ID}`,
      }),
      bootstrap.PLEX_SERVER_MACHINE_ID,
    ),
    requestInterests: createRequestInterestReconciler(
      context,
      bootstrap.PLEX_SERVER_MACHINE_ID,
    ),
    ...createLibraryMaintenanceFacets(
      context,
      createGates(bootstrap.ENVIRONMENT).subtitleMaintenance,
    ),
    plexPresentation: presentationActivities(
      context,
      bootstrap,
      temporal.authorizePresentation,
    ),
    seriesPackFeed: {
      matchSeriesPackFeedSource: createSeriesPackFeedFacetV1(context),
    },
    catalogCoverage: createCatalogCoverageFacet(context),
    libraryScan: createLibraryScanFacet(context),
    legacyHandover: createLegacyHandoverFacet(context, environment),
    linkCheck: createLinkCheckFacet(context, temporal.schedules),
    ...createPlexRuntimeFacets(context, async () => {
      const flag = await behavior.get("plexEventHintsEnabled");
      return flag.value;
    }),
    activities: {
      ...createMediaNetworkActivities(context, lifecycle),
      ...createPlexEventActivities(context, async () => {
        const flag = await behavior.get("plexEventHintsEnabled");
        return flag.value;
      }),
    },
    close: async () => {
      await temporal.close();
      await context.db.$disconnect();
    },
  };
}
