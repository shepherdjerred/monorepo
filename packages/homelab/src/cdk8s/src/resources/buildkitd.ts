import type { Chart } from "cdk8s";
import { Size } from "cdk8s";
import {
  ConfigMap,
  Cpu,
  Deployment,
  DeploymentStrategy,
  Namespace,
  Node,
  NodeLabelQuery,
  PersistentVolumeAccessMode,
  PersistentVolumeClaim,
  PersistentVolumeMode,
  Probe,
  Service,
  Volume,
} from "cdk8s-plus-31";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import {
  setRevisionHistoryLimit,
  withCommonProps,
} from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import { NVME_STORAGE_CLASS_LZ4 } from "@shepherdjerred/homelab/cdk8s/src/misc/storage/storage-classes.ts";
import {
  CI_NODE_HOSTNAME,
  ciNodeTaintedNode,
} from "@shepherdjerred/homelab/cdk8s/src/misc/nodes.ts";
import versions, {
  firstPartyImageRecipe,
} from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import { WOODPECKER_CI_NAMESPACE } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/ci/woodpecker-credentials.ts";
import { CI_STEP_POD_LABEL } from "@shepherdjerred/homelab/cdk8s/src/resources/woodpecker/pod-labels.ts";
import { imageRefreshBuildkitIngress } from "@shepherdjerred/homelab/cdk8s/src/resources/delivery/image-refresh-boundary.ts";
import {
  dnsEgressRule,
  nsPeer,
  tcp,
  prometheusIngressRule,
  publicWebEgressRule,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";

// Plaintext gRPC port. BuildKit serves the build API here; the buildx `remote`
// driver in CI connects to it in-cluster. No TLS/mTLS: the endpoint is a
// ClusterIP Service reachable only inside the cluster (never a Tailscale/tunnel
// ingress), on a single-tenant homelab. The NetworkPolicy below restricts
// ingress to the CI step pods of the woodpecker-ci namespace.
const PORT = 1234;

// HTTP debug endpoint: serves Prometheus /metrics (and pprof). Scraped by the
// buildkitd ServiceMonitor (see resources/monitoring/buildkitd.ts); the
// NetworkPolicy below opens it to the prometheus namespace only.
const DEBUG_PORT = 6060;

// Keep the on-disk build cache bounded well under the PVC size so BuildKit's GC
// always has headroom and the volume can never fill. Limit usage to 480 GiB of
// a 600 GiB PVC, retaining 120 GiB of free space for active solves and metadata:
// sweep short-lived build contexts and git checkouts first (48 GiB / 48h), retain
// `RUN --mount=type=cache` mounts (`sccache-rust`, `cargo-registry`, `cargo-git`)
// across weekends and multi-day gaps (48 GiB / 336h = 14d), and then enforce the
// overall ceiling before evicting reusable base and toolchain layers.
const CACHE_PVC = Size.gibibytes(600);
const GC_EPHEMERAL_MAX_USED_BYTES = 48 * 1024 * 1024 * 1024;
const GC_CACHEMOUNT_MAX_USED_BYTES = 48 * 1024 * 1024 * 1024;
const GC_MAX_USED_BYTES = 480 * 1024 * 1024 * 1024;
const GC_MIN_FREE_BYTES = 120 * 1024 * 1024 * 1024;

// buildkitd.toml: listen on tcp for the remote driver, and cap the cache with a
// GC policy so the compressed ZFS volume stays bounded (an unbounded build
// cache once froze the node).
const BUILDKITD_TOML = `
debug = false

[grpc]
  address = [ "tcp://0.0.0.0:${String(PORT)}" ]

[worker.oci]
  enabled = true
  gc = true
  # Bound concurrent solve steps: a full-fleet bake (all ~15 targets, cold
  # cache) with unbounded parallelism OOMKilled the daemon at its previous
  # 12Gi limit (PR #1668 build 6303). Every fan-out needs a concurrency
  # bound; 8 matches the CPU limit and keeps peak memory proportional.
  max-parallelism = 8
  # Sweep short-lived build contexts and git checkouts after 48h, keep
  # RUN --mount=type=cache mounts (sccache-rust, cargo-registry, cargo-git) warm
  # for 14 days (336h), then enforce both an upper cache bound and free-space
  # reserve across all records. keepBytes is a retention floor, not a capacity
  # ceiling, and therefore cannot prevent a warm cache from filling the PVC.
  [[worker.oci.gcpolicy]]
    keepDuration = "48h"
    maxUsedSpace = ${String(GC_EPHEMERAL_MAX_USED_BYTES)}
    filters = ["type==source.local", "type==source.git.checkout"]

  [[worker.oci.gcpolicy]]
    keepDuration = "336h"
    maxUsedSpace = ${String(GC_CACHEMOUNT_MAX_USED_BYTES)}
    filters = ["type==exec.cachemount"]

  [[worker.oci.gcpolicy]]
    maxUsedSpace = ${String(GC_MAX_USED_BYTES)}
    minFreeSpace = ${String(GC_MIN_FREE_BYTES)}
    keepDuration = 0
    all = true

[worker.containerd]
  enabled = false
`;

/**
 * The daemon image the Deployment runs.
 *
 * - `upstream` (default): moby/buildkit from the version catalog.
 * - `rewrite-reuse`: packages/homelab/images/buildkitd, the same release with
 *   one patch that reuses timestamp-rewritten layer blobs instead of
 *   re-gzipping every cached layer on every push. It is a first-party image,
 *   so it binds through its Delivery recipe like every other first-party
 *   workload, and renders only once that image is registered.
 */
export type BuildkitdImage = "upstream" | "rewrite-reuse";

function buildkitdImage(image: BuildkitdImage): string {
  return image === "rewrite-reuse"
    ? firstPartyImageRecipe("buildkitd")
    : `moby/buildkit:${versions["moby/buildkit"]}`;
}

export function createBuildkitdDeployment(
  chart: Chart,
  options: {
    readonly image?: BuildkitdImage;
    readonly imageRefreshEnabled?: boolean;
  } = {},
) {
  // Own namespace, separate from `woodpecker-ci`: this is a long-running service,
  // not a CI batch job, and keeping it out of the CI namespace keeps that
  // separation obvious. PSA `privileged` because rootful buildkitd needs it.
  // CI reaches this at
  // buildkitd-buildkitd-service.buildkitd.svc.cluster.local:1234 (the Service
  // construct id is "buildkitd-service" under the "buildkitd" chart, and
  // resource-name hashes are disabled — the chart id is the prefix).
  new Namespace(chart, "buildkitd-namespace", {
    metadata: {
      name: "buildkitd",
      labels: {
        "pod-security.kubernetes.io/enforce": "privileged",
        "pod-security.kubernetes.io/audit": "privileged",
        "pod-security.kubernetes.io/warn": "privileged",
      },
    },
  });

  const config = new ConfigMap(chart, "buildkitd-config", {
    data: { "buildkitd.toml": BUILDKITD_TOML },
  });

  // Rebuildable cache — explicitly excluded from Velero backup (a cache is
  // pointless to restore, and it can be large).
  const cache = new PersistentVolumeClaim(chart, "buildkitd-cache-liskov", {
    storageClassName: NVME_STORAGE_CLASS_LZ4,
    accessModes: [PersistentVolumeAccessMode.READ_WRITE_ONCE],
    volumeMode: PersistentVolumeMode.FILE_SYSTEM,
    storage: CACHE_PVC,
    metadata: {
      // The old buildkitd-cache claim is node-affined to torvalds. A new name
      // lets WaitForFirstConsumer bind this replacement cache on liskov
      // without taking the image builder down before the cutover.
      name: "buildkitd-cache-liskov",
      labels: {
        "velero.io/backup": "disabled",
        "velero.io/exclude-from-backup": "true",
      },
    },
  });

  const deployment = new Deployment(chart, "buildkitd", {
    replicas: 1,
    // A single writer owns the RWO cache volume; never run two at once.
    strategy: DeploymentStrategy.recreate(),
  });
  deployment.scheduling.attract(
    Node.labeled(NodeLabelQuery.is("kubernetes.io/hostname", CI_NODE_HOSTNAME)),
  );
  deployment.scheduling.tolerate(ciNodeTaintedNode());

  // Register QEMU user-mode handlers for arm64 in the node kernel before the
  // daemon starts, so it advertises linux/arm64 and can build multi-platform
  // images (the public macos-cross-compiler images ship for amd64 and arm64).
  // The registration is kernel-global and uses the fix-binary flag, so it
  // survives this container exiting; re-running it is idempotent.
  deployment.addInitContainer(
    withCommonProps({
      name: "binfmt",
      image: `tonistiigi/binfmt:${versions["tonistiigi/binfmt"]}`,
      args: ["--install", "arm64"],
      securityContext: {
        privileged: true,
        allowPrivilegeEscalation: true,
        ensureNonRoot: false,
        readOnlyRootFilesystem: false,
      },
      resources: {
        cpu: { request: Cpu.millis(50), limit: Cpu.millis(500) },
        memory: { request: Size.mebibytes(32), limit: Size.mebibytes(128) },
      },
    }),
  );

  deployment.addContainer(
    withCommonProps({
      name: "buildkitd",
      image: buildkitdImage(options.image ?? "upstream"),
      args: [
        "--config",
        "/etc/buildkit/buildkitd.toml",
        "--debugaddr",
        `0.0.0.0:${String(DEBUG_PORT)}`,
      ],
      ports: [
        { name: "buildkit", number: PORT },
        { name: "metrics", number: DEBUG_PORT },
      ],
      securityContext: {
        // Rootful buildkitd needs privileged for the OCI worker.
        privileged: true,
        // MUST be true here: cdk8s-plus defaults allowPrivilegeEscalation to
        // false, and the API server rejects a Deployment that sets it false
        // while privileged is true ("cannot set allowPrivilegeEscalation to
        // false and privileged to true") — which left the buildkitd Deployment
        // permanently invalid and its ArgoCD app unhealthy.
        allowPrivilegeEscalation: true,
        ensureNonRoot: false,
        readOnlyRootFilesystem: false,
      },
      resources: {
        cpu: {
          // Requests small so it costs little while idle; limit high so a real
          // parallel bake gets CPU.
          request: Cpu.millis(500),
          limit: Cpu.units(8),
        },
        memory: {
          request: Size.gibibytes(5),
          // 12Gi OOMKilled buildkitd into a crash loop on PR #1668's build:
          // a full-fleet bake (every Dockerfile changed → all ~15 targets
          // solving in parallel, fully cold cache) needs far more than 12Gi
          // at peak, and every global-input change (pipeline.yml,
          // .dockerignore, bake scripts) produces exactly that build shape.
          // liskov has ~83Gi allocatable and step pods request well under
          // half of it, so 32Gi leaves ample headroom for the rest of CI.
          limit: Size.gibibytes(32),
        },
      },
      // A TCP check on the gRPC port is a sufficient, cheap readiness signal.
      liveness: Probe.fromTcpSocket({ port: PORT }),
      readiness: Probe.fromTcpSocket({ port: PORT }),
      volumeMounts: [
        {
          path: "/var/lib/buildkit",
          volume: Volume.fromPersistentVolumeClaim(
            chart,
            "buildkitd-cache-volume",
            cache,
          ),
        },
        {
          path: "/etc/buildkit",
          volume: Volume.fromConfigMap(
            chart,
            "buildkitd-config-volume",
            config,
          ),
        },
      ],
    }),
  );

  setRevisionHistoryLimit(deployment);

  const service = new Service(chart, "buildkitd-service", {
    // The ServiceMonitor selects this Service by label — cdk8s-plus puts no
    // labels on the Service itself, only on the pods, so set one explicitly.
    metadata: { labels: { app: "buildkitd" } },
    selector: deployment,
    ports: [
      { port: PORT, name: "buildkit" },
      { port: DEBUG_PORT, name: "metrics" },
    ],
  });

  // The gRPC endpoint is plaintext and privileged — restrict ingress to the
  // CI step pods (woodpecker-ci namespace) so nothing else in the cluster can
  // drive builds through it.
  new KubeNetworkPolicy(chart, "buildkitd-ingress-netpol", {
    metadata: { name: "buildkitd-ingress-netpol" },
    spec: {
      podSelector: {},
      policyTypes: ["Ingress"],
      ingress: [
        {
          // CI step pods only. Other pods of the namespace, such as the
          // Temporal maintenance worker, never drive builds.
          from: [
            {
              ...nsPeer(WOODPECKER_CI_NAMESPACE),
              podSelector: {
                matchExpressions: [
                  { key: CI_STEP_POD_LABEL, operator: "Exists" },
                ],
              },
            },
          ],
          ports: [tcp(PORT)],
        },
        ...(options.imageRefreshEnabled === true
          ? [imageRefreshBuildkitIngress()]
          : []),
        // Prometheus scrapes the debug endpoint (/metrics, pprof) only.
        prometheusIngressRule([DEBUG_PORT]),
      ],
    },
  });

  // Egress is broad on purpose. buildkitd pulls base images from and pushes
  // images and cache to Docker Hub, and every Dockerfile RUN step runs in this
  // pod's network namespace, fetching whatever its package managers and
  // `curl` lines name, over HTTPS or plain HTTP (Ubuntu's apt mirrors). Those
  // destinations follow the build inputs, so the rule admits any public
  // address on 443 and 80. Private and tailnet ranges stay closed: a build
  // reaches no cluster peer but DNS.
  new KubeNetworkPolicy(chart, "buildkitd-egress-netpol", {
    metadata: { name: "buildkitd-egress-netpol" },
    spec: {
      podSelector: {},
      policyTypes: ["Egress"],
      egress: [dnsEgressRule(), publicWebEgressRule()],
    },
  });

  return { deployment, service, config, cache };
}
