import {
  temporalMetricsAddressEnv,
  temporalTelemetryEgressRules,
} from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/telemetry.ts";
import { temporalAddressEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/address.ts";
import { createHash } from "node:crypto";
import { ApiObject, JsonPatch, Size, type Chart } from "cdk8s";
import {
  ConfigMap,
  Cpu,
  EnvValue,
  FsGroupChangePolicy,
  PersistentVolumeClaim,
  Pods,
  Probe,
  SeccompProfileType,
  Secret,
  Service,
  Volume,
} from "cdk8s-plus-31";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import {
  dnsEgressRule,
  flagsEgress,
  nsPeer,
  prometheusIngressRule,
  publicWebEgressRule,
  tcp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { firstPartyImageRecipe } from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import {
  CI_NODE_HOSTNAME,
  ciNodeTaintedNode,
} from "@shepherdjerred/homelab/cdk8s/src/misc/nodes.ts";
import { createServiceMonitor } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/service-monitor.ts";
import { FirstPartyWorker } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/worker.ts";
import { temporalFeatureFlagEnvironment } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/feature-flags.ts";
import { WOODPECKER_CI_NAMESPACE } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/ci/woodpecker-credentials.ts";
import { CI_MAINTENANCE_LOCAL_QUEUE } from "@shepherdjerred/homelab/cdk8s/src/resources/kueue-config.ts";
import {
  WOODPECKER_BUN_CACHE_CLAIM,
  WOODPECKER_BUN_CACHE_CONTROL_CLAIM,
  WOODPECKER_BUN_CACHE_CONTROL_PATH,
  WOODPECKER_BUN_CACHE_GC_CONFIG_MAP,
  WOODPECKER_BUN_CACHE_PATH,
  WOODPECKER_TRIVY_DB_CLAIM,
  WOODPECKER_TRIVY_DB_PATH,
  WOODPECKER_UV_CACHE_CLAIM,
  WOODPECKER_UV_CACHE_PATH,
} from "@shepherdjerred/homelab/cdk8s/src/resources/woodpecker/caches.ts";
import { telemetryEnv } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";

/**
 * Temporal worker that maintains the CI caches in place.
 *
 * It lives in the CI namespace rather than with the other Temporal workers
 * because the work is filesystem work: it mounts the same ReadWriteMany claims
 * the step pods do and prunes them from the inside. Nothing else can — the
 * claims are node-local NVMe on the CI node, and a claim is only mountable
 * from its own namespace.
 *
 * That namespace is Kueue-managed, so this pod is admitted like any CI pod,
 * but against its own small queue: a long-running worker holding CI quota
 * would shrink every build's budget for good.
 *
 * Its activities are Temporal Schedules (`ci-bun-cache-gc`,
 * `ci-uv-cache-prune-weekly`, `ci-trivy-db-refresh`), not Kubernetes CronJobs,
 * and the alerts in monitoring/rules/woodpecker.ts watch whether those
 * schedules are still succeeding.
 *
 * Kometa rides along here for the same reason it always did: it is the one
 * other recurring subprocess that needs a long-lived writable workspace, and
 * giving it a second worker would double the idle footprint on the CI node.
 */
const NAMESPACE = WOODPECKER_CI_NAMESPACE;
const WORKER_NAME = "temporal-maintenance-worker";
const WORKER_LABELS = {
  app: WORKER_NAME,
  component: "maintenance-worker",
};
/** Where the collector script is projected; the activity invokes it by path. */
export const MAINTENANCE_SCRIPT_PATH = "/woodpecker/maintenance";

const WORKER_IMAGE = firstPartyImageRecipe("temporal-worker");

const KOMETA_CONFIG = `libraries:
  Movies:
    collection_files:
      - default: basic
      - default: imdb
      - default: tmdb
    overlay_files:
      - default: resolution
      - default: audio_codec
      - default: ratings
  TV Shows:
    collection_files:
      - default: basic
      - default: imdb
      - default: tmdb
    overlay_files:
      - default: resolution
      - default: audio_codec
      - default: ratings

settings:
  cache: true
  cache_expiration: 60
  asset_directory: /tmp/kometa-assets
  sync_mode: sync
  show_missing_season_assets: false
  show_missing_episode_assets: false
  show_options: false

plex:
  url: http://media-plex-service.media.svc.cluster.local:32400
  token: <<plextoken>>

tmdb:
  apikey: <<tmdbapikey>>
  language: en
`;

function createKometaConfig(chart: Chart): ConfigMap {
  return new ConfigMap(chart, "temporal-maintenance-kometa-config", {
    metadata: {
      name: "temporal-maintenance-kometa-config",
      namespace: NAMESPACE,
    },
    data: { "config.yml": KOMETA_CONFIG },
  });
}

function createKometaSecrets(chart: Chart): {
  plex: ReturnType<typeof Secret.fromSecretName>;
  credentials: ReturnType<typeof Secret.fromSecretName>;
} {
  const plexItem = onePasswordSecret(
    chart,
    "temporal-maintenance-kometa-plex-1p",
    "xov5k65uwjmm3nfhc7udwmvhny",
    { name: "temporal-maintenance-kometa-plex-secrets", namespace: NAMESPACE },
  );
  const credentialsItem = onePasswordSecret(
    chart,
    "temporal-maintenance-kometa-credentials-1p",
    "gjrl6xqfupvhwnhgmjsncokiou",
    { name: "temporal-maintenance-kometa-credentials", namespace: NAMESPACE },
  );
  return {
    plex: Secret.fromSecretName(
      chart,
      "temporal-maintenance-kometa-plex-secret",
      plexItem.name,
    ),
    credentials: Secret.fromSecretName(
      chart,
      "temporal-maintenance-kometa-credentials-secret",
      credentialsItem.name,
    ),
  };
}

export function createWoodpeckerMaintenanceWorker(chart: Chart): void {
  const config = createKometaConfig(chart);
  const secrets = createKometaSecrets(chart);
  const turboCacheSecret = Secret.fromSecretName(
    chart,
    "temporal-maintenance-turbo-cache-secret",
    "ci-turbo-cache-credentials",
  );
  const bunCache = Volume.fromPersistentVolumeClaim(
    chart,
    "temporal-maintenance-bun-cache-volume",
    PersistentVolumeClaim.fromClaimName(
      chart,
      "temporal-maintenance-bun-cache",
      WOODPECKER_BUN_CACHE_CLAIM,
    ),
  );
  const sourceCacheMounts = ["main", "pr", "control"].map((kind) => ({
    path: `/woodpecker/source-${kind}`,
    volume: Volume.fromPersistentVolumeClaim(
      chart,
      `source-${kind}-volume`,
      PersistentVolumeClaim.fromClaimName(
        chart,
        `source-${kind}-claim`,
        `woodpecker-source-${kind}`,
      ),
    ),
  }));
  const bunCacheControl = Volume.fromPersistentVolumeClaim(
    chart,
    "temporal-maintenance-bun-cache-control-volume",
    PersistentVolumeClaim.fromClaimName(
      chart,
      "temporal-maintenance-bun-cache-control",
      WOODPECKER_BUN_CACHE_CONTROL_CLAIM,
    ),
  );
  const uvCache = Volume.fromPersistentVolumeClaim(
    chart,
    "temporal-maintenance-uv-cache-volume",
    PersistentVolumeClaim.fromClaimName(
      chart,
      "temporal-maintenance-uv-cache",
      WOODPECKER_UV_CACHE_CLAIM,
    ),
  );
  const trivyDb = Volume.fromPersistentVolumeClaim(
    chart,
    "temporal-maintenance-trivy-db-volume",
    PersistentVolumeClaim.fromClaimName(
      chart,
      "temporal-maintenance-trivy-db",
      WOODPECKER_TRIVY_DB_CLAIM,
    ),
  );
  const gcScript = Volume.fromConfigMap(
    chart,
    "temporal-maintenance-gc-script-volume",
    ConfigMap.fromConfigMapName(
      chart,
      "temporal-maintenance-gc-script",
      WOODPECKER_BUN_CACHE_GC_CONFIG_MAP,
    ),
    { defaultMode: 0o555 },
  );
  const kometaConfig = Volume.fromConfigMap(
    chart,
    "temporal-maintenance-kometa-config-volume",
    config,
    { items: { "config.yml": { path: "config.yml" } } },
  );
  const kometaState = Volume.fromEmptyDir(
    chart,
    "temporal-maintenance-kometa-state",
    "kometa-state",
  );
  const plexSecretVolume = Volume.fromSecret(
    chart,
    "temporal-maintenance-kometa-plex-volume",
    secrets.plex,
    { items: { password: { path: "plex-token" } } },
  );
  const tmdbSecretVolume = Volume.fromSecret(
    chart,
    "temporal-maintenance-kometa-tmdb-volume",
    secrets.credentials,
    { items: { TMDB_API_KEY: { path: "tmdb-api-key" } } },
  );
  const turboCacheTokenVolume = Volume.fromSecret(
    chart,
    "temporal-maintenance-turbo-cache-token-volume",
    turboCacheSecret,
    { items: { TURBO_TOKEN: { path: "token" } } },
  );

  const worker = new FirstPartyWorker(chart, "temporal-maintenance-workload", {
    name: WORKER_NAME,
    revisionHistoryLimit: 5,
    deployment: {
      automountServiceAccountToken: false,
      metadata: {
        name: WORKER_NAME,
        namespace: NAMESPACE,
        annotations: {
          "ignore-check.kube-linter.io/run-as-non-root":
            "CI cache writers run as root; maintenance must share their UID to prune cache entries",
        },
      },
      podMetadata: {
        labels: {
          ...WORKER_LABELS,
          "kueue.x-k8s.io/queue-name": CI_MAINTENANCE_LOCAL_QUEUE,
        },
        annotations: {
          "sjer.red/kometa-config-sha256": createHash("sha256")
            .update(KOMETA_CONFIG)
            .digest("hex"),
        },
      },
      securityContext: {
        fsGroup: 1000,
        fsGroupChangePolicy: FsGroupChangePolicy.ON_ROOT_MISMATCH,
      },
    },
    containers: () => ({
      init: [
        {
          name: "copy-kometa-config",
          image: WORKER_IMAGE,
          command: ["/bin/sh", "-c"],
          args: ["cp /etc/kometa-config/config.yml /etc/kometa/config.yml"],
          securityContext: {
            user: 0,
            group: 0,
            ensureNonRoot: false,
            allowPrivilegeEscalation: false,
            readOnlyRootFilesystem: false,
            seccompProfile: { type: SeccompProfileType.RUNTIME_DEFAULT },
          },
          resources: {
            cpu: { request: Cpu.millis(10), limit: Cpu.millis(100) },
            memory: {
              request: Size.mebibytes(16),
              limit: Size.mebibytes(64),
            },
            // cdk8s-plus renders ephemeral storage in whole gibibytes.
            ephemeralStorage: {
              request: Size.gibibytes(1),
              limit: Size.gibibytes(1),
            },
          },
          volumeMounts: [
            {
              path: "/etc/kometa-config",
              volume: kometaConfig,
              readOnly: true,
            },
            { path: "/etc/kometa", volume: kometaState },
          ],
        },
      ],
      main: {
        name: WORKER_NAME,
        image: WORKER_IMAGE,
        ports: [
          { name: "metrics", number: 9464 },
          { name: "app-metrics", number: 9465 },
        ],
        securityContext: {
          // The CI image has no USER directive and writes the shared cache as
          // root. Run maintenance with the same UID so root-owned cache entries
          // remain writable and prunable after GC.
          user: 0,
          group: 0,
          ensureNonRoot: false,
          allowPrivilegeEscalation: false,
          readOnlyRootFilesystem: false,
          seccompProfile: { type: SeccompProfileType.RUNTIME_DEFAULT },
        },
        resources: {
          cpu: { request: Cpu.millis(500), limit: Cpu.millis(2000) },
          memory: { request: Size.gibibytes(1), limit: Size.gibibytes(2) },
          // Kometa's cache and logs live on emptyDir, which counts here.
          ephemeralStorage: {
            request: Size.gibibytes(1),
            limit: Size.gibibytes(8),
          },
        },
        startup: Probe.fromHttpGet("/healthz", { port: 9465 }),
        liveness: Probe.fromHttpGet("/healthz", { port: 9465 }),
        readiness: Probe.fromHttpGet("/healthz", { port: 9465 }),
        envVariables: {
          // This role's worker.ts main() calls initializeCallGraphTracing()
          // unconditionally on every boot, which loads feature-flag config
          // before anything else; without FEATURE_FLAGS_MODE that throws
          // immediately, crash-looping this worker.
          ...temporalFeatureFlagEnvironment(),
          ...temporalAddressEnv(),
          TEMPORAL_NAMESPACE: EnvValue.fromValue("prod"),
          ...temporalMetricsAddressEnv(),
          TEMPORAL_WORKER_ROLE: EnvValue.fromValue("maintenance"),
          ENVIRONMENT: EnvValue.fromValue("production"),
          ...telemetryEnv({ serviceName: WORKER_NAME }),
          HOME: EnvValue.fromValue("/tmp"),
          KOMETA_PLEXTOKEN_FILE: EnvValue.fromValue(
            "/run/secrets/kometa-plex/plex-token",
          ),
          KOMETA_TMDBAPIKEY_FILE: EnvValue.fromValue(
            "/run/secrets/kometa-tmdb/tmdb-api-key",
          ),
          TURBO_CACHE_TOKEN_FILE: EnvValue.fromValue(
            "/run/secrets/turbo-cache/token",
          ),
        },
        volumeMounts: [
          { path: WOODPECKER_BUN_CACHE_PATH, volume: bunCache },
          ...sourceCacheMounts,
          { path: WOODPECKER_BUN_CACHE_CONTROL_PATH, volume: bunCacheControl },
          { path: WOODPECKER_UV_CACHE_PATH, volume: uvCache },
          { path: WOODPECKER_TRIVY_DB_PATH, volume: trivyDb },
          { path: MAINTENANCE_SCRIPT_PATH, volume: gcScript, readOnly: true },
          // Kometa writes logs and cache beside config.yml. Keep its state
          // writable and project only the declarative configuration read-only.
          { path: "/etc/kometa", volume: kometaState },
          {
            path: "/run/secrets/kometa-plex",
            volume: plexSecretVolume,
            readOnly: true,
          },
          {
            path: "/run/secrets/kometa-tmdb",
            volume: tmdbSecretVolume,
            readOnly: true,
          },
          {
            path: "/run/secrets/turbo-cache",
            volume: turboCacheTokenVolume,
            readOnly: true,
          },
          {
            path: "/tmp",
            volume: Volume.fromEmptyDir(
              chart,
              "temporal-maintenance-tmp",
              "tmp",
            ),
          },
        ],
      },
    }),
    // Policy targets the CI namespace explicitly, so it renders below.
    policies: [],
  });
  worker.deployment.scheduling.tolerate(ciNodeTaintedNode());
  // A nodeSelector rather than cdk8s-plus's node affinity: the CI namespace's
  // pod guard (`ci-pod-guard.ts`) requires one on every pod created there.
  ApiObject.of(worker.deployment).addJsonPatch(
    JsonPatch.add("/spec/template/spec/nodeSelector", {
      "kubernetes.io/hostname": CI_NODE_HOSTNAME,
    }),
  );

  const maintenanceSelector = Pods.select(
    chart,
    "temporal-maintenance-worker-selector",
    { labels: { component: "maintenance-worker" } },
  );
  new Service(chart, "temporal-maintenance-worker-metrics-service", {
    metadata: {
      name: "temporal-maintenance-worker-metrics",
      namespace: NAMESPACE,
      labels: { component: "maintenance-worker-metrics" },
    },
    selector: maintenanceSelector,
    ports: [{ name: "metrics", port: 9464 }],
  });
  createServiceMonitor(chart, {
    name: "temporal-maintenance-worker-metrics",
    namespace: NAMESPACE,
    matchLabels: { component: "maintenance-worker-metrics" },
  });
  new Service(chart, "temporal-maintenance-worker-app-metrics-service", {
    metadata: {
      name: "temporal-maintenance-worker-app-metrics",
      namespace: NAMESPACE,
      labels: { component: "maintenance-worker-app-metrics" },
    },
    selector: maintenanceSelector,
    ports: [{ name: "app-metrics", port: 9465, targetPort: 9465 }],
  });
  createServiceMonitor(chart, {
    name: "temporal-maintenance-worker-app-metrics",
    namespace: NAMESPACE,
    port: "app-metrics",
    matchLabels: { component: "maintenance-worker-app-metrics" },
  });

  // Only Prometheus connects, to the two metrics ports.
  //
  // Egress names the cluster peers, then opens the public web broadly. The
  // link-rot scan's lychee checks every http and https link in the
  // repository's Markdown, so its destinations are whatever the docs link to;
  // Kometa, the Trivy DB refresh and the scans' git clones also fetch over
  // HTTPS. lychee.toml already skips private and tailnet hosts, which this
  // rule leaves closed. A link on a port other than 443 or 80 is reported
  // unreachable rather than checked.
  new KubeNetworkPolicy(chart, "temporal-maintenance-worker-netpol", {
    metadata: {
      name: "temporal-maintenance-worker-netpol",
      namespace: NAMESPACE,
    },
    spec: {
      podSelector: { matchLabels: { component: "maintenance-worker" } },
      policyTypes: ["Ingress", "Egress"],
      ingress: [prometheusIngressRule([9464, 9465])],
      egress: [
        dnsEgressRule(),
        {
          to: [
            {
              ...nsPeer("temporal"),
              podSelector: { matchLabels: { app: "temporal-server" } },
            },
          ],
          ports: [tcp(7233)],
        },
        flagsEgress(),
        ...temporalTelemetryEgressRules(),
        // `/v8/clean` on `ci-cache` (TURBO_CACHE_CLEAN_URL).
        { to: [nsPeer("ci-cache")], ports: [tcp(7380)] },
        // Kometa's Plex API (KOMETA_CONFIG).
        { to: [nsPeer("media")], ports: [tcp(32_400)] },
        publicWebEgressRule(),
      ],
    },
  });
}
