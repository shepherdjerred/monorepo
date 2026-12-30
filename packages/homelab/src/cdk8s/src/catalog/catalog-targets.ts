/**
 * The reviewed, non-derivable half of each catalog recipe (Delivery model,
 * sections 4.7 and 4.19): which Application constructor realises an
 * environment, which stages an operator attests, which recipes take the
 * `platform` shared lock, the oracles Git declares, and the acquired images an
 * upstream chart's values pin. Everything else in a recipe is serialised from
 * the constructors by `catalog-revisions.ts`.
 */
import type {
  Monitor,
  RecipeDefinition,
} from "@shepherdjerred/delivery/model-contract";

/**
 * `cluster-nodes` (Delivery model X13): one operator-run environment per node.
 * There is no node adapter; the operator upgrades the node by hand and
 * attests each stage, and the recipe wraps the host with the images the
 * upgrade moves: the node's Talos factory installer and the kubelet.
 */
export const NODE_RECIPES: Readonly<
  Record<string, Extract<RecipeDefinition, { kind: "operator-run" }>>
> = Object.fromEntries(
  ["liskov", "torvalds"].map((node) => [
    `cluster-nodes/${node}`,
    {
      kind: "operator-run",
      wrapped: {
        kind: "host",
        instance: `host:${node}`,
        components: [`image:installer-${node}`, "image:kubelet"],
      },
      stages: ["talos-upgrade", "kubernetes-upgrade"],
    },
  ]),
);

/**
 * Channel environments (Delivery model, section 5): a release to an audience
 * publishes the build's artifact to the store if absent, moves the pointer and
 * reads it back. webring/latest is the npm `latest` dist-tag of the webring
 * package; its tarball is the service's archive:webring-package component.
 */
export const CHANNEL_RECIPES: Readonly<
  Record<string, Extract<RecipeDefinition, { kind: "channel" }>>
> = {
  "webring/latest": {
    kind: "channel",
    store: "npm",
    name: "webring",
    pointer: "latest",
    forwardOnly: false,
    artifactComponent: "archive:webring-package",
  },
};

/**
 * Operator-run environments (section 5) and the stages the operator's
 * attestation covers. `cluster-admission` can deny admission to the whole
 * cluster, so its oracle is the T7 canary: a server-side dry-run pod and
 * volume claim plus an Application sync-options update.
 */
export const OPERATOR_RUN_STAGES: Readonly<Record<string, readonly string[]>> =
  {
    "cluster-admission/prod": ["apply-safety", "sync", "admission-canary"],
    "delivery-data/prod": ["apply-safety", "sync"],
    "temporal-data/prod": ["apply-safety", "sync"],
  };

/** Recipes that act on cluster root objects take the `platform` shared lock (T1). */
export const PLATFORM_LOCK_ENVIRONMENTS: ReadonlySet<string> = new Set([
  "cluster-admission/prod",
  "cluster-platform/prod",
  "cluster-observability/prod",
]);

function scoutMonitor(
  environment: "beta" | "prod",
  matchesThreshold: number,
  policy: Monitor["policy"],
): Monitor {
  // Each beta rank is a distinct receipt at its writer's database. Multiple
  // application pods can report the same ranks, so count each rank once.
  const query =
    environment === "beta"
      ? 'count(max by (rank) ((scout_durable_recent_applied_receipt_timestamp_seconds{environment="beta",git_sha="$gitSha",role="application",rank=~"[1-5]"} > $acceptedAt) <= time())) or on() vector(0)'
      : `sum(increase(scout_durable_receipts_recorded_total{environment="${environment}",git_sha="$gitSha",outcome="applied"}[$window]))`;
  return {
    component: "image:scout-for-lol",
    alarms: {
      matchers: { alertname: "~Scout.*", environment },
      severities: ["warning", "critical"],
    },
    // Discord commands are too rare to settle on: beta saw none in seven
    // days and prod about seven a day, so a command threshold would hold
    // every promotion. Applied match receipts run at roughly 140 a day on
    // beta and 5,300 a day on prod.
    evidence: [
      {
        key: "matches-processed",
        query,
        threshold: matchesThreshold,
      },
    ],
    policy,
  };
}

function starlightKarmaBotMonitor(
  environment: "beta" | "prod",
  policy: Monitor["policy"],
): Monitor {
  const namespace = `starlight-karma-bot-${environment}`;
  const deployment = `${namespace}-starlight-karma-bot-backend`;
  // Starlight Karma Bot is low-volume on Discord and exposes no custom domain
  // counters, so settle as soon as Prometheus records live post-acceptance
  // health evidence: available replicas (passing /live and /ready, which gates
  // on Discord gateway and database readiness), a /metrics scrape at or after
  // acceptance, and zero container restarts over $window.
  const query = `(count((up{namespace="${namespace}",service="starlight-karma-bot-metrics"} == 1) and (timestamp(up{namespace="${namespace}",service="starlight-karma-bot-metrics"}) >= $acceptedAt)) and on() (min((kube_deployment_status_replicas_available{namespace="${namespace}",deployment="${deployment}"} >= 1) and (timestamp(kube_deployment_status_replicas_available{namespace="${namespace}",deployment="${deployment}"}) >= $acceptedAt)) >= 1) and on() ((sum(increase(kube_pod_container_status_restarts_total{namespace="${namespace}"}[$window])) or on() vector(0)) == 0)) or on() vector(0)`;
  return {
    component: "image:starlight-karma-bot",
    alarms: {
      matchers: { alertname: "~StarlightKarmaBot.*", environment },
      severities: ["warning", "critical"],
    },
    evidence: [
      {
        key: "live-health-checks",
        query,
        threshold: 1,
      },
    ],
    policy,
  };
}

/**
 * Automated post-acceptance monitors: beta settles before prod may promote
 * (W3) and holds on an alarm; prod rolls back automatically.
 */
export const ENVIRONMENT_MONITORS: Readonly<Record<string, Monitor>> = {
  "scout-for-lol/beta": scoutMonitor("beta", 5, "hold"),
  "scout-for-lol/prod": scoutMonitor("prod", 50, "automatic"),
  "starlight-karma-bot/beta": starlightKarmaBotMonitor("beta", "hold"),
  "starlight-karma-bot/prod": starlightKarmaBotMonitor("prod", "automatic"),
};

/**
 * Test suites a qualification environment runs as deployment stages on the CI
 * node; each JSON report becomes `test` evidence (V5). None is declared: the
 * Minecraft sandbox qualifies on a Synced and Healthy sync of the candidate
 * image, and its heavy suites stay local runs the committer records.
 */
export const ENVIRONMENT_TESTS: Readonly<
  Record<string, readonly { suite: string; resultPath: string }[]>
> = {};

/**
 * Environments whose release restarts a server people play on. Each holds
 * its release at a leading players-offline step until nobody is connected,
 * so an automatic promotion never disconnects anyone.
 */
export const PLAYER_GATED_ENVIRONMENTS: ReadonlySet<string> = new Set([
  "minecraft/tsmc",
]);

/**
 * Environments whose release restarts a streamer people are watching or
 * listening to, with the gate's bounded hold. Each holds its release at a
 * leading stream-idle step while any voice room plays, but only for
 * `holdLimitMinutes`: after that the release proceeds, because Streambot
 * resumes interrupted sessions at their position after a restart. Streambot
 * ships in the shared `media` Application, so the gate holds every `media`
 * release, not only Streambot's image.
 */
export const STREAM_GATED_ENVIRONMENTS: Readonly<
  Record<string, { holdLimitMinutes: number }>
> = {
  "streambot/prod": { holdLimitMinutes: 180 },
};

/** The leading gate steps an environment's release holds at, in order. */
export function releaseGateSteps(environmentId: string, instance: string) {
  const streamGate = STREAM_GATED_ENVIRONMENTS[environmentId];
  return [
    ...(PLAYER_GATED_ENVIRONMENTS.has(environmentId)
      ? [{ kind: "players-offline", instance }]
      : []),
    ...(streamGate === undefined
      ? []
      : [{ kind: "stream-idle", instance, ...streamGate }]),
  ];
}

/**
 * Chart parameters whose Delivery image is not the component the parameter
 * names. The control-plane chart runs the Temporal worker image, and the
 * sandbox pod guard admits the candidate Storm image of the deployment's own
 * selection and the image accepted in `minecraft/tsmc`, which the minecraft
 * service's tracking reference component carries (A5, R7).
 */
export const IMAGE_PARAMETER_COMPONENTS: Readonly<Record<string, string>> = {
  "delivery.images.delivery-control-plane": "image:temporal-worker",
  "delivery.images.the-storm-server-candidate": "image:the-storm-server",
  "delivery.images.the-storm-server-accepted":
    "image:the-storm-server-accepted",
};

/**
 * Upstream-chart values, and Git-sourced Kustomize image overrides, that pin
 * an acquired image. C2 keeps the pin out of the configuration revision, so
 * each becomes an artifact parameter bound to an acquired image component.
 * Keys are Helm parameter paths, or `kustomize.images.<name>` for a Git
 * source.
 */
export const ACQUIRED_IMAGE_PARAMETERS: Readonly<
  Record<string, Readonly<Record<string, string>>>
> = {
  "1password": {
    "operator.version": "image:onepassword-operator",
  },
  alloy: {
    "image.digest": "image:alloy",
  },
  "alloy-gateway": {
    "image.digest": "image:alloy",
  },
  argocd: {
    "dex.image.tag": "image:dex",
    "global.image.tag": "image:argocd",
    "redis.exporter.image.tag": "image:redis_exporter",
    "redis.image.tag": "image:redis",
  },
  "blackbox-exporter": {
    "image.digest": "image:blackbox-exporter",
  },
  "cert-manager": {
    "acmesolver.image.digest": "image:cert-manager-acmesolver",
    "cainjector.image.digest": "image:cert-manager-cainjector",
    "image.digest": "image:cert-manager-controller",
    "startupapicheck.image.digest": "image:cert-manager-startupapicheck",
    "webhook.image.digest": "image:cert-manager-webhook",
  },
  "cloudflare-operator": {
    "kustomize.images.controller": "image:cloudflare-operator",
  },
  "cluster-trust-manager": {
    "image.digest": "image:trust-manager",
  },
  "intel-device-plugin-operator": {
    "manager.image.tag": "image:intel-deviceplugin-operator",
  },
  "intel-gpu-device-plugin": {
    "image.tag": "image:intel-gpu-plugin",
  },
  kueue: {
    "controllerManager.manager.image.tag": "image:kueue",
  },
  loki: {
    "gateway.image.tag": "image:nginx-unprivileged",
    "loki.image.tag": "image:loki",
    "lokiCanary.image.tag": "image:loki-canary",
    "memcached.image.tag": "image:memcached",
    "memcachedExporter.image.tag": "image:memcached-exporter",
    "sidecar.image.tag": "image:k8s-sidecar",
  },
  "mc-router": { "image.tag": "image:mc-router" },
  nfd: {
    "image.tag": "image:node-feature-discovery",
  },
  openebs: {
    "localpv-provisioner.helperPod.image.tag": "image:linux-utils",
    "localpv-provisioner.localpv.image.tag": "image:provisioner-localpv",
    "zfs-localpv.zfsController.provisioner.image.tag": "image:csi-provisioner",
    "zfs-localpv.zfsController.resizer.image.tag": "image:csi-resizer",
    "zfs-localpv.zfsController.snapshotController.image.tag":
      "image:snapshot-controller",
    "zfs-localpv.zfsController.snapshotter.image.tag": "image:csi-snapshotter",
    "zfs-localpv.zfsNode.driverRegistrar.image.tag":
      "image:csi-node-driver-registrar",
  },
  "postgres-operator": {
    "configGeneral.docker_image": "image:spilo-18",
    "image.tag": "image:postgres-operator",
  },
  prometheus: {
    "grafana.image.tag": "image:grafana",
    "grafana.imageRenderer.image.tag": "image:grafana-image-renderer",
    "kube-state-metrics.image.sha": "image:kube-state-metrics",
    "prometheus-node-exporter.image.digest": "image:node-exporter",
  },
  "prometheus-adapter": {
    "image.tag": "image:prometheus-adapter",
  },
  promtail: {
    "image.tag": "image:promtail",
  },
  pyroscope: {
    "pyroscope.image.tag": "image:pyroscope",
  },
  seaweedfs: {
    "image.tag": "image:seaweedfs",
  },
  tailscale: {
    "operatorConfig.image.digest": "image:k8s-operator",
    "proxyConfig.image.digest": "image:tailscale",
  },
  tempo: {
    "tempo.tag": "image:tempo",
  },
  velero: {
    "image.digest": "image:velero",
    "initContainers[0].image": "image:velero-plugin-for-aws",
    "kubectl.image.tag": "image:kubectl",
  },
};
