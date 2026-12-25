import type { Chart } from "cdk8s";
import { DELIVERY_ACTIVE_DELEGATIONS } from "homelab/src/delivery-ownership.ts";
import { publicHostname, tailnetService } from "homelab/src/platform-model.ts";
import { siteAnalyticsConfiguration } from "@shepherdjerred/homelab/cdk8s/src/misc/analytics.ts";
import { createMinecraftProxyTrust } from "@shepherdjerred/homelab/cdk8s/src/misc/minecraft/proxy-trust.ts";
import { createMinecraftPublicStatus } from "@shepherdjerred/homelab/cdk8s/src/misc/minecraft/public-status.ts";
import { createMinecraftTsmcDataVolume } from "@shepherdjerred/homelab/cdk8s/src/misc/minecraft/tsmc-data-volume.ts";
import { createMinecraftTsmcEgress } from "@shepherdjerred/homelab/cdk8s/src/misc/minecraft/tsmc-egress.ts";
import {
  createMinecraftTsmcMetrics,
  TSMC_METRICS_PORT,
  TSMC_METRICS_PORT_NAME,
} from "@shepherdjerred/homelab/cdk8s/src/misc/minecraft/tsmc-metrics.ts";
import { Size } from "cdk8s";
import {
  IntOrString,
  KubeService,
} from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import { firstPartyImageRepository } from "@shepherdjerred/version-catalog/image-registry";
import { BURST_SERVICE_PRIORITY } from "@shepherdjerred/homelab/cdk8s/src/misc/priority-classes.ts";
import {
  getMinecraftLiveMapPort,
  MINECRAFT_LIVEMAP_PORT,
} from "@shepherdjerred/homelab/cdk8s/src/misc/minecraft/minecraft-ports.ts";
import { createIngress } from "@shepherdjerred/homelab/cdk8s/src/misc/tailscale.ts";
import { createCloudflareTunnelBinding } from "@shepherdjerred/homelab/cdk8s/src/misc/cloudflare-tunnel.ts";
import { NVME_STORAGE_CLASS } from "@shepherdjerred/homelab/cdk8s/src/misc/storage/storage-classes.ts";
import type { HelmValuesForChart } from "@shepherdjerred/homelab/cdk8s/src/misc/typed-helm-parameters.ts";
import {
  liveMapStorageInit,
  liveMapStorageResources,
  liveMapStorageVolumes,
} from "@shepherdjerred/homelab/cdk8s/src/misc/minecraft/livemap-storage.ts";
import { FLAGS_EVALUATION_URL } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";
import {
  ANALYTICS_INGEST_ENDPOINT,
  STORM_ACCOUNT_INTERNAL_ENDPOINT,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import { helmApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";
import {
  FORUM_MINECRAFT_LINK_ITEM,
  FORUM_MINECRAFT_LINK_PORT,
  FORUM_MINECRAFT_LINK_SERVICE,
  FORUM_MINECRAFT_LINK_TOKEN,
} from "@shepherdjerred/homelab/cdk8s/src/resources/storm-forum/minecraft-endpoint.ts";

const NAMESPACE = "minecraft-tsmc";
const LIVEMAP_SERVICE = "minecraft-tsmc-livemap";
/**
 * An itzg chart bump rewrites the `chart` and `app.kubernetes.io/version`
 * labels inside the StatefulSet's `volumeClaimTemplates`, which Kubernetes
 * treats as immutable. The Application ignores that path with
 * `RespectIgnoreDifferences=true`, so a sync never sends it, but
 * `ServerSideApply=true` also turns on Argo CD's server-side diff. That
 * dry-run applies the whole desired StatefulSet without honouring
 * `ignoreDifferences`, fails, and leaves the Application in ComparisonError,
 * so its resource tree, and every Delivery step that reads it, errors. The
 * client-side diff honours the ignored path.
 */
const APPLICATION_METADATA = {
  annotations: {
    "argocd.argoproj.io/compare-options": "ServerSideDiff=false",
  },
};
const analytics = siteAnalyticsConfiguration("ts-mc");
const SECRET_NAME = "minecraft-tsmc-discord";
const RCON_SECRET_NAME = "minecraft-tsmc-brain";
const BRAIN_SECRET_NAME = "minecraft-tsmc-storm-brain";
const STATS_SECRET_NAME = "minecraft-tsmc-storm-stats";
const FORUM_LINK_SECRET_NAME = "minecraft-tsmc-forum-link";
const ACCOUNT_SECRET_NAME = "minecraft-tsmc-storm-account";
const RWF_RECORDING_SECRET_NAME = "minecraft-tsmc-rwf-recording";
const COREPROTECT_SECRET_NAME = "minecraft-tsmc-coreprotect";
// MCBridge agent API (packages/the-storm/plugin/bridge); port-forward only.
const MC_BRIDGE_PORT = 25_580;
const BEDROCK_PORT = 19_132;
const BEDROCK_NODE_PORT = 30_004;

/**
 * The Paper version baked into docker.io/shepherdjerred/the-storm-server. The
 * chart's VERSION env overrides the image's, and itzg reads the Paper config
 * defaults from /opt/paper-defaults/<VERSION>, so this must equal the image's
 * Paper (packages/the-storm/server/plugins.json; minecraft-tsmc.test.ts checks
 * it).
 */
export const THE_STORM_PAPER_VERSION = "26.3";

/** The mirror is qualified by CI; source ownership switches only at explicit cutover. */
export function minecraftChartRepository(
  delegations: Readonly<Record<string, string>> = DELIVERY_ACTIVE_DELEGATIONS,
): string {
  const owner = delegations["minecraft-tsmc"];
  if (owner === undefined)
    return "https://itzg.github.io/minecraft-server-charts/";
  if (owner !== "minecraft/tsmc")
    throw new Error(
      "TSMC chart mirror requires its reviewed Delivery environment",
    );
  return "https://charts.tailnet-1a49.ts.net";
}

/**
 * minecraft-tsmc runs The Storm's own image (packages/the-storm/server): Paper
 * pre-patched, every plugin jar pinned by sha256 and baked in, and the
 * repository-owned config delivered by the image (itzg's /plugins sync plus
 * PATCH_DEFINITIONS). The child release also owns render-cache storage and its
 * migration script; gameplay configuration remains in the image.
 */
/** Objects the root renders beside the Application; the `minecraft-tsmc-companion` companion chart renders the same objects under transition rendering. */
export function createMinecraftTsmcResources(chart: Chart): void {
  createMinecraftProxyTrust(chart, NAMESPACE, 25_565);
  createMinecraftPublicStatus(chart);
  createMinecraftTsmcEgress(chart);
  createMinecraftTsmcMetrics(chart);
  createMinecraftTsmcDataVolume(chart);
  // The Storm bridge credentials. Required fields (UPPERCASE_SNAKE labels, matching
  // the env-var ref below): DISCORD_BOT_TOKEN. Channel routing lives in Git.
  onePasswordSecret(
    chart,
    "minecraft-tsmc-discord-1p",
    "yqp25gif2grm5gkg6l44e6vmxy",
    { name: SECRET_NAME, namespace: NAMESPACE },
  );

  onePasswordSecret(
    chart,
    "minecraft-tsmc-brain-1p",
    "mpv7cti3fpwrfobgr6ydnemydy",
    { name: RCON_SECRET_NAME, namespace: NAMESPACE },
  );

  // The agent reads the same owner-managed brain bearer token from its own
  // namespace; Kubernetes secrets cannot cross namespace boundaries.
  onePasswordSecret(chart, "minecraft-tsmc-storm-brain-1p", "storm-brain", {
    name: BRAIN_SECRET_NAME,
    namespace: NAMESPACE,
  });

  // The Storm stats outbox exporter authenticates to storm-stats:7422 with the
  // same bearer token mounted in the storm-stats namespace.
  onePasswordSecret(chart, "minecraft-tsmc-storm-stats-1p", "storm-stats", {
    name: STATS_SECRET_NAME,
    namespace: NAMESPACE,
  });
  onePasswordSecret(
    chart,
    "minecraft-tsmc-forum-link-1p",
    FORUM_MINECRAFT_LINK_ITEM,
    { name: FORUM_LINK_SECRET_NAME, namespace: NAMESPACE },
  );
  onePasswordSecret(chart, "minecraft-tsmc-storm-account-1p", "storm-account", {
    name: ACCOUNT_SECRET_NAME,
    namespace: NAMESPACE,
  });

  // Search and Destroy recordings pseudonymise players with an HMAC over this
  // salt. Its own item so it is projected only into the game namespace.
  // Required field (concealed, UPPERCASE_SNAKE label): RWF_RECORDING_SALT.
  onePasswordSecret(
    chart,
    "minecraft-tsmc-rwf-recording-1p",
    "the-storm-rwf-recording",
    { name: RWF_RECORDING_SECRET_NAME, namespace: NAMESPACE },
  );

  // CoreProtect donation key. Its own item so it is projected only into the
  // game namespace. Required field (concealed, UPPERCASE_SNAKE label):
  // COREPROTECT_DONATION_KEY.
  onePasswordSecret(
    chart,
    "minecraft-tsmc-coreprotect-1p",
    "the-storm-coreprotect",
    { name: COREPROTECT_SECRET_NAME, namespace: NAMESPACE },
  );

  // The companion updates routes before the server's player-offline gate.
  // A numeric target port keeps both revisions of the StatefulSet routable.
  new KubeService(chart, LIVEMAP_SERVICE, {
    metadata: { name: LIVEMAP_SERVICE, namespace: NAMESPACE },
    spec: {
      selector: { app: "minecraft-tsmc" },
      ports: [
        {
          name: "livemap",
          protocol: "TCP",
          port: MINECRAFT_LIVEMAP_PORT,
          targetPort: IntOrString.fromNumber(MINECRAFT_LIVEMAP_PORT),
        },
      ],
    },
  });
  createIngress(chart, "minecraft-tsmc-livemap-ingress", {
    namespace: "minecraft-tsmc",
    service: LIVEMAP_SERVICE,
    port: MINECRAFT_LIVEMAP_PORT,
    hosts: [tailnetService(LIVEMAP_SERVICE)],
    proxyClass: "medium",
  });

  createCloudflareTunnelBinding(chart, "minecraft-tsmc-livemap-cf-tunnel", {
    hostname: publicHostname("livemap.ts-mc.net"),
    serviceName: LIVEMAP_SERVICE,
    namespace: "minecraft-tsmc",
    disableDnsUpdates: true,
    port: MINECRAFT_LIVEMAP_PORT,
  });
}

/**
 * Keep the RakNet and NetherNet container ports without a chart Service.
 * `service.enabled` is what adds the container port. `embedded` puts that port
 * on the ClusterIP Service and skips `minecraft-tsmc-<name>`. This cluster
 * allocates a NodePort number once, so a second Service cannot also take
 * 30004 for TCP.
 */
function bedrockContainerPort(protocol: "TCP" | "UDP", name: string) {
  return {
    service: {
      enabled: true,
      embedded: true,
      port: BEDROCK_PORT,
    },
    protocol,
    containerPort: BEDROCK_PORT,
    name,
    ingress: { enabled: false },
  };
}

/**
 * Public Bedrock on node 30004. UDP is RakNet. TCP is NetherNet signaling.
 * The router publishes both as 19132 and, for saved servers, as 30004.
 * Gameplay stays on the separate UDP 30005 Service.
 */
function bedrockNodePortService(): object {
  const chartVersion = versions.minecraft;
  return {
    apiVersion: "v1",
    kind: "Service",
    metadata: {
      name: "minecraft-tsmc-bedrock",
      namespace: NAMESPACE,
      labels: {
        app: "minecraft-tsmc-bedrock",
        chart: `minecraft-${chartVersion}`,
        release: "minecraft-tsmc",
        heritage: "Helm",
        "app.kubernetes.io/name": "minecraft",
        "app.kubernetes.io/instance": "minecraft-tsmc",
        "app.kubernetes.io/version": chartVersion,
      },
    },
    spec: {
      type: "NodePort",
      externalTrafficPolicy: "Local",
      selector: { app: "minecraft-tsmc" },
      ports: [
        {
          name: "bedrock",
          port: BEDROCK_PORT,
          targetPort: "bedrock",
          nodePort: BEDROCK_NODE_PORT,
          protocol: "UDP",
        },
        {
          name: "nether-signal",
          port: BEDROCK_PORT,
          targetPort: "nether-signal",
          nodePort: BEDROCK_NODE_PORT,
          protocol: "TCP",
        },
      ],
    },
  };
}

export function createMinecraftTsmcApp(chart: Chart) {
  createMinecraftTsmcResources(chart);

  const minecraftValues: HelmValuesForChart<"minecraft"> = {
    replicaCount: 1,
    // Maintenance owns deliberate stop/start; normal operation stays available.
    workloadAsStatefulSet: true,
    extraPodSpec: {
      priorityClassName: BURST_SERVICE_PRIORITY,
      // The chart evaluates extraPodSpec values as template strings.
      automountServiceAccountToken: "false",
    },
    initContainers: [liveMapStorageInit()],
    extraVolumes: liveMapStorageVolumes(),
    extraDeploy: [...liveMapStorageResources(), bedrockNodePortService()],
    strategyType: "RollingUpdate",
    // mc-router annotation for hostname-based routing (must be top-level)
    serviceAnnotations: {
      // mc-router (1.56.5 through 1.57.1) ignores defaultServer when externalServerName is present.
      // The default handles both Storm hostnames and IP-based directory pings.
      "mc-router.itzg.me/defaultServer": "true",
      "mc-router.itzg.me/autoScaleDown": "false",
    },
    // The chart sets no command or args, so the image's storm-entrypoint runs.
    image: {
      repository: firstPartyImageRepository("the-storm-server"),
      pullSecret: "dockerhub-pull-minecraft-tsmc",
      // Delivery preserves its frozen image.tag parameter on the live source.
    },
    // Sized for the Search and Destroy world: up to 100 ticking Citizens bot
    // players share this server with survival. The rwfbots load profile
    // (packages/the-storm/plugin/modules/sndbots/LOAD.md) found 100 bots add
    // under one core and that 6 CPUs tick no faster than 4, since the tick is
    // one main thread: survival's earlier 2 cores plus one for the bots. The
    // 8G heap also needs native-memory headroom while loading and upgrading
    // chunks: the previous 10Gi container limit OOM-killed a pregeneration scan.
    // CPU stays unlimited so bursts are not throttled. The memory request is
    // the measured p95 working set (11.34Gi over 14d to 2026-11-08).
    resources: {
      requests: {
        memory: "11648Mi",
        cpu: "3",
      },
      limits: {
        memory: "16Gi",
      },
    },
    minecraftServer: {
      eula: true,
      // Vanilla Normal for newcomers. The Storm's mobs module raises mob
      // damage to Hard's 1.5x as each player's active playtime progresses
      // (mobs.yml `progression`).
      difficulty: "normal",
      maxPlayers: 20,
      levelType: "NORMAL",
      levelSeed: "-7243611913275695076",
      viewDistance: 10,
      memory: "8G",
      motd: "The Storm | Survival",
      pvp: true,
      gameMode: "survival",
      forcegameMode: true,
      // Vanilla spawn protection off: the towns module protects spawn with
      // admin regions, and vanilla protection would stop non-ops using the
      // windmill Storm Shards altar.
      spawnProtection: 0,
      ops: "",
      // TYPE and VERSION repeat the image's own env: the chart always renders
      // TYPE (default VANILLA), and VERSION selects the baked Paper defaults.
      version: THE_STORM_PAPER_VERSION,
      type: "PAPER",
      serviceType: "ClusterIP",
      // The Storm owns gameplay and locks; the image retires every stale jar.
      removeOldMods: true,

      extraPorts: [
        getMinecraftLiveMapPort(),
        bedrockContainerPort("UDP", "bedrock"),
        bedrockContainerPort("TCP", "nether-signal"),
        {
          // NetherNet gameplay. Geyser tells clients to use the IPv4-only
          // address ipv4.ddns.sjer.red:19133 after the signaling handshake.
          // This port is not what players type.
          service: {
            enabled: true,
            type: "NodePort",
            port: 19_133,
            nodePort: 30_005,
            externalTrafficPolicy: "Local",
          },
          protocol: "UDP",
          containerPort: 19_133,
          name: "bedrock-webrtc",
          ingress: { enabled: false },
        },
        {
          // The Storm's Prometheus exporter. Embedded in the ClusterIP Service
          // so the ServiceMonitor in createMinecraftTsmcResources selects it.
          service: { enabled: true, embedded: true, port: TSMC_METRICS_PORT },
          protocol: "TCP",
          containerPort: TSMC_METRICS_PORT,
          name: TSMC_METRICS_PORT_NAME,
          ingress: { enabled: false },
        },
        {
          // MCBridge (mc-harness agent API). No Service or ingress: agents
          // reach it only through `kubectl port-forward` with the bearer token.
          service: { enabled: false, port: MC_BRIDGE_PORT },
          protocol: "TCP",
          containerPort: MC_BRIDGE_PORT,
          name: "bridge",
          ingress: { enabled: false },
        },
      ],

      rcon: {
        enabled: true,
        withGeneratedPassword: false,
        existingSecret: RCON_SECRET_NAME,
        secretKey: "MINECRAFT_RCON_PASSWORD",
      },
    },
    persistence: {
      storageClass: NVME_STORAGE_CLASS,
      dataDir: {
        Size: Size.gibibytes(128).asString(),
        enabled: true,
      },
    },

    extraEnv: {
      // Ensure the empty list reaches itzg's OPS_FILE synchronization logic.
      OPS: "",
      // Empty OPS must clear persisted ops.json entries, not merge with them.
      EXISTING_OPS_FILE: "SYNCHRONIZE",
      FLAGS_URL: FLAGS_EVALUATION_URL,
      FLAGS_DEPLOYMENT: "minecraft/tsmc",
      THESTORM_ERRORS_DSN:
        "http://9eff368596be4b3dbc8b0116e92ff2dc@errors-ingest.errors.svc.cluster.local:7371/20",
      ANALYTICS_INGEST_URL: ANALYTICS_INGEST_ENDPOINT.url,
      ANALYTICS_WRITE_TOKEN: analytics.projectToken,
      CFG_PROXY_PROTOCOL: "true",
      // Private forum status uses UDP Query, without the PROXY-only game port.
      ENABLE_QUERY: "true",
      QUERY_PORT: "25565",
      // Kicks idle players after 60 minutes (server.properties
      // player-idle-timeout, formerly set by the synced server.properties).
      PLAYER_IDLE_TIMEOUT: "60",
      STORM_BRAIN_BEARER_TOKEN: {
        valueFrom: {
          secretKeyRef: {
            name: BRAIN_SECRET_NAME,
            key: "STORM_BRAIN_BEARER_TOKEN",
          },
        },
      },
      STORM_STATS_INGEST_URL:
        "http://storm-stats.storm-stats.svc.cluster.local:7422/api/v1/ingest",
      STORM_STATS_INGEST_TOKEN: {
        valueFrom: {
          secretKeyRef: {
            name: STATS_SECRET_NAME,
            key: "STORM_STATS_INGEST_TOKEN",
          },
        },
      },
      STORM_FORUM_INTERNAL_ORIGIN: `http://${FORUM_MINECRAFT_LINK_SERVICE}.storm-forum.svc.cluster.local:${String(FORUM_MINECRAFT_LINK_PORT)}`,
      [FORUM_MINECRAFT_LINK_TOKEN]: {
        valueFrom: {
          secretKeyRef: {
            name: FORUM_LINK_SECRET_NAME,
            key: FORUM_MINECRAFT_LINK_TOKEN,
          },
        },
      },
      STORM_ACCOUNT_PUBLIC_ORIGIN: "https://account.ts-mc.net",
      STORM_ACCOUNT_INTERNAL_ORIGIN: STORM_ACCOUNT_INTERNAL_ENDPOINT.url,
      STORM_ACCOUNT_LOGIN_HMAC_KEY: {
        valueFrom: {
          secretKeyRef: {
            name: ACCOUNT_SECRET_NAME,
            key: "STORM_ACCOUNT_LOGIN_HMAC_KEY",
          },
        },
      },
      STORM_ACCOUNT_INTERNAL_TOKEN: {
        valueFrom: {
          secretKeyRef: {
            name: ACCOUNT_SECRET_NAME,
            key: "STORM_ACCOUNT_INTERNAL_TOKEN",
          },
        },
      },
      // MCBridge disables itself without this token; same storm-brain item.
      MC_BRIDGE_TOKEN: {
        valueFrom: {
          secretKeyRef: { name: BRAIN_SECRET_NAME, key: "MC_BRIDGE_TOKEN" },
        },
      },
      MC_BRIDGE_BIND: "0.0.0.0",
      // The Storm's Prometheus /metrics exporter; unset disables it.
      THESTORM_METRICS_BIND: `0.0.0.0:${String(TSMC_METRICS_PORT)}`,
      // rwf refuses to enable with recording on and no salt.
      RWF_RECORDING_SALT: {
        valueFrom: {
          secretKeyRef: {
            name: RWF_RECORDING_SECRET_NAME,
            key: "RWF_RECORDING_SALT",
          },
        },
      },
      // Empty in the image so CI and sandboxes boot unregistered. Production
      // replaces that default; a missing secret refuses to start the pod.
      CFG_COREPROTECT_DONATION_KEY: {
        valueFrom: {
          secretKeyRef: {
            name: COREPROTECT_SECRET_NAME,
            key: "COREPROTECT_DONATION_KEY",
          },
        },
      },
      DISCORD_BOT_TOKEN: {
        valueFrom: {
          secretKeyRef: { name: SECRET_NAME, key: "DISCORD_BOT_TOKEN" },
        },
      },
      // #server in The Storm Discord guild.
      DISCORD_CHANNEL_ID: "1558666120507162634",
    },
    // Give the stopped-save conversion time before kubelet starts the ordinary
    // liveness checks. This probe still requires Paper to serve a status ping.
    startupProbe: {
      enabled: true,
      command: ["mc-monitor", "status", "--use-proxy", "--timeout", "750ms"],
      periodSeconds: 10,
      failureThreshold: 90,
    },
    // mc-health ignores positional arguments. Call mc-monitor directly so
    // Paper receives the required HAProxy PROXY header before the status ping.
    livenessProbe: {
      command: ["mc-monitor", "status", "--use-proxy", "--timeout", "2s"],
      timeoutSeconds: 5,
    },
    readinessProbe: {
      command: ["mc-monitor", "status", "--use-proxy", "--timeout", "2s"],
      timeoutSeconds: 5,
    },
  };

  // DNS records are now managed by mc-router

  return helmApplication(chart, {
    name: "minecraft-tsmc",
    namespace: "minecraft-tsmc",
    metadata: APPLICATION_METADATA,
    chart: "minecraft",
    repoUrl: minecraftChartRepository(),
    targetRevision: versions.minecraft,
    valuesObject: minecraftValues,
    revisionHistoryLimit: 2,
    // Ignore Service fields that Kubernetes fills with defaults (chart templates null/empty values)
    ignoreDifferences: [
      {
        group: "apps",
        kind: "StatefulSet",
        jsonPointers: [
          "/spec/podManagementPolicy",
          "/spec/revisionHistoryLimit",
          "/spec/persistentVolumeClaimRetentionPolicy",
          "/spec/volumeClaimTemplates",
        ],
      },
      {
        // No `group` — Service is in the core API group. ArgoCD's Application Go
        // types mark `group` as omitempty, so any write through the ArgoCD API
        // drops an explicit "" from the live CR, leaving the apps app-of-apps
        // perpetually OutOfSync against a manifest that includes it.
        kind: "Service",
        jsonPointers: [
          "/metadata/annotations/mc-router.itzg.me~1autoScaleUp",
          "/spec/clusterIP",
          "/spec/clusterIPs",
          "/spec/ipFamilies",
          "/spec/ipFamilyPolicy",
          "/spec/internalTrafficPolicy",
          "/spec/sessionAffinity",
        ],
      },
    ],
    syncPolicy: {
      automated: { enabled: true },
      // ServerSideApply needed to avoid "annotation exceeds 262KB limit" error
      syncOptions: [
        "CreateNamespace=true",
        "ServerSideApply=true",
        "RespectIgnoreDifferences=true",
        "ApplyOutOfSyncOnly=true",
      ],
    },
  });
}
