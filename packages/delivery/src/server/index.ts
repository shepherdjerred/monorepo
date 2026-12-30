import { hostname } from "node:os";
import * as Sentry from "@sentry/bun";
import { reportingOptionsFromEnv } from "@shepherdjerred/bugsink-config/server";
import { initConsoleTracing } from "@shepherdjerred/console-server";
import {
  initFeatureFlags,
  shutdownFeatureFlags,
} from "@shepherdjerred/feature-flags";
import { runCliPrismaMigrations } from "@shepherdjerred/prisma-migrator";
import { BootstrapSchema, behaviorConfig } from "#infrastructure/config.ts";
import { createDatabase } from "#infrastructure/database.ts";
import { Delivery } from "#infrastructure/delivery.ts";
import { createQualifier } from "#infrastructure/qualification.ts";
import { createRecoveryInspector } from "#infrastructure/recovery.ts";
import { createFirstReleaseNamespaceReader } from "#infrastructure/argo-recovery/first-release-native.ts";
import { createWorkerJobsReader } from "#infrastructure/argo-recovery/test-stage-jobs.ts";
import { createApplicationReader } from "#infrastructure/kubernetes/application-reader.ts";
import {
  createForumBundleReader,
  createForumBundleVerifier,
} from "#infrastructure/forum/bundle-verifier.ts";
import {
  createForumBaselineInspector,
  createForumBaselineReader,
} from "#infrastructure/forum/baseline-inspector.ts";
import { createApp } from "./app.ts";
import { githubAuthenticatedTransport } from "#infrastructure/upstream-source.ts";
import { createRevisionCatalogReader } from "#infrastructure/acquisition/revision-catalog.ts";
import { createMainCatalogReader } from "#infrastructure/catalog/main-reader.ts";
import { createTrustedProxyAddresses } from "#infrastructure/ingress/proxy.ts";
import { createWorkerRecoveryReader } from "#infrastructure/worker-pool/recovery-observation.ts";
import { createChangeListener } from "#infrastructure/change-feed/listener.ts";
import { createEnrichment } from "#infrastructure/enrichment/enrichment.ts";
import { createDrain } from "./drain.ts";
import { runShutdown, shutdownSteps } from "./shutdown/shutdown.ts";
import { createRequestLoad, MEMORY_WATCH_MS } from "./request-load.ts";
import { createEndpointDrainObserver } from "#infrastructure/kubernetes/endpoint-reader.ts";
import {
  resolveDeliveryMigrationsDir,
  runDeliverySmoke,
} from "./smoke/index.ts";

async function startDeliveryServer(): Promise<void> {
  Sentry.init(reportingOptionsFromEnv());
  const tracing = initConsoleTracing({ defaultServiceName: "delivery" });
  const bootstrap = BootstrapSchema.parse(Bun.env);
  const clientRoot = Bun.env["DELIVERY_CLIENT_ROOT"]?.trim();
  await initFeatureFlags({
    onInitializationFailure: () => {
      console.warn("Delivery flags unavailable; safe defaults apply");
    },
  });
  const database = createDatabase(bootstrap.DATABASE_URL);
  const policy = {
    executorConcurrency: () =>
      behaviorConfig(bootstrap.ENVIRONMENT).value("executorConcurrency"),
    leaseSeconds: () =>
      behaviorConfig(bootstrap.ENVIRONMENT).value("leaseSeconds"),
    rollbackWindowDays: () =>
      behaviorConfig(bootstrap.ENVIRONMENT).value("rollbackWindowDays"),
    selfHealEnabled: () =>
      behaviorConfig(bootstrap.ENVIRONMENT).value("selfHealEnabled"),
    reclaimWindowDays: async () => {
      const { value, source } = await behaviorConfig(bootstrap.ENVIRONMENT).get(
        "rollbackWindowDays",
      );
      return source === "flag" ? value : undefined;
    },
  };
  const delivery = new Delivery(database, bootstrap.WOODPECKER_REPO_ID);
  delivery.policy = policy;
  const changeFeed = createChangeListener(bootstrap.DATABASE_URL);
  void changeFeed.start();
  const enrichment = createEnrichment({
    database,
    enabledSources: () =>
      behaviorConfig(bootstrap.ENVIRONMENT).value("enrichmentSources"),
    woodpecker: {
      origin: bootstrap.WOODPECKER_URL,
      repositoryId: bootstrap.WOODPECKER_REPO_ID,
      token: bootstrap.WOODPECKER_TOKEN,
    },
    github: {
      owner: "shepherdjerred",
      name: "monorepo",
      token: bootstrap.DELIVERY_GH_TOKEN,
    },
    argocd: {
      origin: bootstrap.ARGOCD_SERVER_URL,
      token: bootstrap.ARGOCD_RECOVERY_TOKEN,
    },
  });
  const forumBundleReader =
    bootstrap.DELIVERY_FORUM_S3_ACCESS_KEY_ID === undefined ||
    bootstrap.DELIVERY_FORUM_S3_SECRET_ACCESS_KEY === undefined
      ? undefined
      : createForumBundleReader({
          endpoint: "https://seaweedfs-s3.tailnet-1a49.ts.net",
          accessKeyId: bootstrap.DELIVERY_FORUM_S3_ACCESS_KEY_ID,
          secretAccessKey: bootstrap.DELIVERY_FORUM_S3_SECRET_ACCESS_KEY,
        });
  const readApplication = createApplicationReader();
  const drain = createDrain({
    unrouted: createEndpointDrainObserver(hostname()),
  });
  const load = createRequestLoad();
  const streams = new AbortController();
  // The pod was OOM-killed under bursts nothing logged (FM-184): name what is in
  // flight whenever resident memory is high.
  setInterval(() => {
    load.watchMemory(() => process.memoryUsage());
  }, MEMORY_WATCH_MS).unref();
  const app = createApp({
    ...(clientRoot !== undefined && clientRoot.length > 0
      ? { clientRoot }
      : {}),
    reportError: (error) => {
      Sentry.captureException(error);
    },
    drain,
    streamsEnd: streams.signal,
    load,
    delivery,
    workerRecoveryReaders: {
      readApplication,
      readKubernetes: createWorkerRecoveryReader(),
    },
    changeFeed,
    enrichment,
    errorsApiUrl: bootstrap.ERRORS_API_URL,
    trackerApiUrl: bootstrap.TRACKER_API_URL,
    incidentsApiUrl: bootstrap.INCIDENTS_API_URL,
    ...(forumBundleReader === undefined
      ? {}
      : { verifyForumBundle: createForumBundleVerifier(forumBundleReader) }),
    inspectForumBaseline: createForumBaselineInspector({
      readApplication,
      readKubernetes: createForumBaselineReader(),
      observationToken: bootstrap.DELIVERY_FORUM_OBSERVATION_TOKEN,
    }),
    ciOrigin: bootstrap.WOODPECKER_URL,
    ciRepositoryId: bootstrap.WOODPECKER_REPO_ID,
    upstreamFetch: githubAuthenticatedTransport(bootstrap.DELIVERY_GH_TOKEN),
    revisionCatalog: createRevisionCatalogReader({
      ciOrigin: bootstrap.WOODPECKER_URL,
      repositoryId: bootstrap.WOODPECKER_REPO_ID,
      ciToken: bootstrap.WOODPECKER_TOKEN,
    }),
    mainCatalogReader: createMainCatalogReader({
      ciOrigin: bootstrap.WOODPECKER_URL,
      repositoryId: bootstrap.WOODPECKER_REPO_ID,
      ciToken: bootstrap.WOODPECKER_TOKEN,
      githubFetch: githubAuthenticatedTransport(bootstrap.DELIVERY_GH_TOKEN),
    }),
    qualifyBuild: createQualifier({
      origin: bootstrap.WOODPECKER_URL,
      repositoryId: bootstrap.WOODPECKER_REPO_ID,
      token: bootstrap.WOODPECKER_TOKEN,
      recordSourceCommit: (report) => delivery.recordSourceCommit(report),
    }),
    inspectRecovery: createRecoveryInspector({
      readApplication,
      readFirstReleaseNamespace: createFirstReleaseNamespaceReader(),
      readWorkerJobs: createWorkerJobsReader(),
    }),
    config: {
      publicOrigin: bootstrap.PUBLIC_ORIGIN,
      machineCredentials: bootstrap.DELIVERY_MACHINE_CREDENTIALS,
      writesEnabled: () =>
        behaviorConfig(bootstrap.ENVIRONMENT).value("writesEnabled"),
      operatorLogins: () =>
        behaviorConfig(bootstrap.ENVIRONMENT).value("operatorLogins"),
      trustedProxyAddresses: createTrustedProxyAddresses(),
      ...policy,
    },
    peerAddress: (request) => server.requestIP(request)?.address ?? null,
  });
  const server = Bun.serve({
    hostname: bootstrap.HOST,
    port: bootstrap.PORT,
    // SSE streams send 8 s heartbeats; 60 s prevents transient event-loop pauses
    // from severing open EventSource connections and triggering resync storms.
    idleTimeout: 60,
    fetch: app.fetch,
  });
  console.warn(`Delivery listening on ${String(server.port)}`);
  async function stop() {
    const clean = await runShutdown(
      shutdownSteps({
        drain,
        streams,
        server,
        changeFeed,
        database,
        featureFlags: shutdownFeatureFlags,
        errorReporting: () => Sentry.close(2000),
        tracing,
      }),
    );
    // A dropped trace connection would keep the process alive.
    process.exit(clean ? 0 : 1);
  }
  process.once("SIGINT", () => {
    void stop();
  });
  process.once("SIGTERM", () => {
    void stop();
  });
}

if (process.argv.includes("--smoke")) {
  const clientRoot = Bun.env["DELIVERY_CLIENT_ROOT"]?.trim();
  await runDeliverySmoke(
    resolveDeliveryMigrationsDir(),
    clientRoot !== undefined && clientRoot.length > 0 ? clientRoot : undefined,
  );
} else if (process.argv.includes("--migrate")) {
  await runCliPrismaMigrations({
    serviceName: "delivery",
    migrationsDir: resolveDeliveryMigrationsDir(),
  });
} else {
  await startDeliveryServer();
}
