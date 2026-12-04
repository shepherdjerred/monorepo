import { hostname } from "node:os";
import { createPrivateKey } from "node:crypto";
import { access } from "node:fs/promises";
import {
  initFeatureFlags,
  shutdownFeatureFlags,
} from "@shepherdjerred/feature-flags";
import { BootstrapSchema, behaviorConfig } from "#infrastructure/config.ts";
import { createDatabase } from "#infrastructure/database.ts";
import { Delivery } from "#infrastructure/delivery.ts";
import { createQualifier } from "#infrastructure/qualification.ts";
import { startImageRefreshTls } from "./image-refresh/image-refresh-tls.ts";
import { imageRefreshAuthorizationHandler } from "./image-refresh/image-refresh-authorization.ts";
import { createRecoveryInspector } from "#infrastructure/recovery.ts";
import { createFirstReleaseNamespaceReader } from "#infrastructure/argo-recovery/first-release-native.ts";
import { createWorkerJobsReader } from "#infrastructure/argo-recovery/test-stage-jobs.ts";
import { createApplicationReader } from "#infrastructure/kubernetes/application-reader.ts";
import { createMinecraftRecoveryInspector } from "#infrastructure/minecraft-recovery/inspector.ts";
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
import { createTrmnlArchiveReader } from "@shepherdjerred/ops-clients/trmnl-archive.ts";
import { createTrmnlPluginClient } from "@shepherdjerred/ops-clients/trmnl.ts";
import { createTrmnlRecoveryInspector } from "#infrastructure/trmnl-recovery.ts";
import { createTrustedProxyAddresses } from "#infrastructure/ingress/proxy.ts";
import { createWorkerRecoveryReader } from "#infrastructure/worker-pool/recovery-observation.ts";
import { createChangeListener } from "#infrastructure/change-feed/listener.ts";
import { createEnrichment } from "#infrastructure/enrichment/enrichment.ts";
import { createDrain } from "./drain.ts";
import { createRequestLoad, MEMORY_WATCH_MS } from "./request-load.ts";
import { createEndpointDrainObserver } from "#infrastructure/kubernetes/endpoint-reader.ts";
import {
  approvedImageRefreshRunner,
  imageRefreshRegistryMode,
} from "#infrastructure/image-refresh/image-refresh-config.ts";
import { createImageRefreshServices } from "#infrastructure/image-refresh/image-refresh-services.ts";

const bootstrap = BootstrapSchema.parse(Bun.env);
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
const inspectTrmnl =
  bootstrap.DELIVERY_TRMNL_S3_ACCESS_KEY_ID === undefined ||
  bootstrap.DELIVERY_TRMNL_S3_SECRET_ACCESS_KEY === undefined ||
  bootstrap.TRMNL_API_KEY === undefined
    ? undefined
    : createTrmnlRecoveryInspector({
        readArchive: createTrmnlArchiveReader({
          accessKeyId: bootstrap.DELIVERY_TRMNL_S3_ACCESS_KEY_ID,
          secretAccessKey: bootstrap.DELIVERY_TRMNL_S3_SECRET_ACCESS_KEY,
        }),
        client: createTrmnlPluginClient({ token: bootstrap.TRMNL_API_KEY }),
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
const approvedRunner = await approvedImageRefreshRunner(
  "/etc/delivery/image-refresh/runner-image",
);
const flagsUrl = bootstrap.FLAGS_URL;
function signingKeyReady(key: string | undefined) {
  if (key === undefined) return false;
  try {
    return createPrivateKey(key).asymmetricKeyType === "ed25519";
  } catch {
    return false;
  }
}
const imageRefresh =
  approvedRunner === undefined ||
  flagsUrl === undefined ||
  bootstrap.DELIVERY_IMAGE_REFRESH_SIGNING_KEY === undefined ||
  !signingKeyReady(bootstrap.DELIVERY_IMAGE_REFRESH_SIGNING_KEY) ||
  bootstrap.DELIVERY_IMAGE_REFRESH_REGISTRY_USERNAME === undefined ||
  bootstrap.DELIVERY_IMAGE_REFRESH_REGISTRY_TOKEN === undefined ||
  bootstrap.DELIVERY_IMAGE_REFRESH_TLS_DIR === undefined
    ? undefined
    : createImageRefreshServices({
        delivery,
        repositoryId: bootstrap.WOODPECKER_REPO_ID,
        ciOrigin: bootstrap.WOODPECKER_URL,
        ciToken: bootstrap.WOODPECKER_TOKEN,
        githubToken: bootstrap.DELIVERY_GH_TOKEN,
        approvedRunnerImage: approvedRunner,
        signingKey: bootstrap.DELIVERY_IMAGE_REFRESH_SIGNING_KEY,
        registryCredentials: {
          username: bootstrap.DELIVERY_IMAGE_REFRESH_REGISTRY_USERNAME,
          token: bootstrap.DELIVERY_IMAGE_REFRESH_REGISTRY_TOKEN,
        },
        kubernetesIdentityDirectory: "/var/run/delivery-image-refresh-reader",
        registry: () => imageRefreshRegistryMode(flagsUrl),
      });
const imageRefreshListener: {
  current: Awaited<ReturnType<typeof startImageRefreshTls>> | undefined;
} = { current: undefined };
// The pod was OOM-killed under bursts nothing logged (FM-184): name what is in
// flight whenever resident memory is high.
setInterval(() => {
  load.watchMemory(() => process.memoryUsage());
}, MEMORY_WATCH_MS).unref();
const app = createApp({
  drain,
  load,
  ...(imageRefresh === undefined ? {} : { imageRefresh: imageRefresh.routes }),
  imageRefreshReady: async () => {
    if (
      imageRefresh === undefined ||
      bootstrap.WOODPECKER_TOKEN === undefined ||
      bootstrap.DELIVERY_GH_TOKEN === undefined ||
      imageRefreshListener.current?.server.listening !== true
    )
      return false;
    try {
      await Promise.all([
        access("/var/run/delivery-image-refresh-reader/token"),
        access("/var/run/delivery-image-refresh-reader/ca.crt"),
      ]);
      return true;
    } catch {
      return false;
    }
  },
  delivery,
  workerRecoveryReaders: {
    readApplication,
    readKubernetes: createWorkerRecoveryReader(),
  },
  changeFeed,
  enrichment,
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
    ...(inspectTrmnl === undefined ? {} : { inspectTrmnl }),
  }),
  inspectMinecraftRecovery: createMinecraftRecoveryInspector({
    controllerOrigin:
      "http://delivery-tsmc-controller.delivery-tsmc-controller.svc.cluster.local:7356",
    readApplication,
  }),
  config: {
    publicOrigin: bootstrap.PUBLIC_ORIGIN,
    machineCredentials: bootstrap.DELIVERY_MACHINE_CREDENTIALS,
    writesEnabled: () =>
      behaviorConfig(bootstrap.ENVIRONMENT).value("writesEnabled"),
    enabledEnvironments: () =>
      behaviorConfig(bootstrap.ENVIRONMENT).value("enabledEnvironments"),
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
imageRefreshListener.current =
  bootstrap.DELIVERY_IMAGE_REFRESH_TLS_DIR === undefined
    ? undefined
    : await startImageRefreshTls({
        directory: bootstrap.DELIVERY_IMAGE_REFRESH_TLS_DIR,
        port: 7354,
        dispatch: imageRefreshAuthorizationHandler(imageRefresh?.authorize),
        onRotationFailure: () => {
          console.error(
            "Image refresh TLS rotation failed; restarting Delivery",
          );
          process.exit(1);
        },
      });
console.warn(`Delivery listening on ${String(server.port)}`);
async function shutdown() {
  // Stop only once proxies have stopped routing here (drain.ts); a pod that
  // stops listening at once refuses its own rollout's readbacks.
  await drain.untilDrained();
  await imageRefreshListener.current?.close();
  await server.stop();
  await changeFeed.stop();
  await database.$disconnect();
  await shutdownFeatureFlags();
}
process.once("SIGINT", () => {
  void shutdown();
});
process.once("SIGTERM", () => {
  void shutdown();
});
