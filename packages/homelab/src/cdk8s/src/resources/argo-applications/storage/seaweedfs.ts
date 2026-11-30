import { firstPartyImageRecipe } from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import { tailnetService } from "homelab/src/platform-model.ts";
import type { Chart } from "cdk8s";
import { Size } from "cdk8s";
import {
  IntOrString,
  KubeNetworkPolicy,
  KubePersistentVolumeClaim,
  KubeService,
  Quantity,
} from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import { Namespace } from "cdk8s-plus-31";
import type { HelmValuesForChart } from "@shepherdjerred/homelab/cdk8s/src/misc/typed-helm-parameters.ts";
import { NVME_STORAGE_CLASS } from "@shepherdjerred/homelab/cdk8s/src/misc/storage/storage-classes.ts";
import {
  getPvcBackupLabels,
  getPvcBackupPolicy,
} from "@shepherdjerred/homelab/cdk8s/src/backup-policy/pvc-backup-policy.ts";
import { createIngress } from "@shepherdjerred/homelab/cdk8s/src/misc/tailscale.ts";
import { createSeaweedfsBackup } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/storage/seaweedfs-backup.ts";
import {
  nsPeer,
  tailscaleIngressRule,
  prometheusIngressRule,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import { helmApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";

const FILER_UPSTREAM_PORT = 8888;
const FILER_GATEWAY_PORT = 8889;
const FILER_AUTH_SECRET = "seaweedfs-filer-auth";
export const FILER_GATEWAY_CONFIG = `{
  admin off
  auto_https off
}

:${FILER_GATEWAY_PORT.toString()} {
  handle /health {
    respond "ok" 200
  }
  handle {
    basic_auth {
      operator {$SEAWEEDFS_FILER_BASIC_HASH}
    }
    reverse_proxy 127.0.0.1:${FILER_UPSTREAM_PORT.toString()}
  }
}
`;

export function createSeaweedfsNamespace(chart: Chart): void {
  new Namespace(chart, "seaweedfs-namespace", {
    metadata: {
      name: "seaweedfs",
      annotations: { "argocd.argoproj.io/sync-wave": "-2" },
      labels: {
        "pod-security.kubernetes.io/enforce": "privileged",
      },
    },
  });
}

/** Objects the root renders beside the Application; the `seaweedfs-companion` companion chart renders the same objects under transition rendering. */
export function createSeaweedfsResources(chart: Chart): void {
  // Adopt and expand the existing claims before changing immutable Helm claim
  // templates. Preserve their names and bindings; the root release owns quota
  // changes, while SeaweedFS continues mounting the same datasets.
  for (const [name, storage] of [
    ["data-filer-seaweedfs-filer-0", "4Gi"],
    ["data-seaweedfs-volume-0", "3072Gi"],
  ] as const) {
    new KubePersistentVolumeClaim(chart, `${name}-capacity`, {
      metadata: {
        name,
        namespace: "seaweedfs",
        labels: getPvcBackupLabels(getPvcBackupPolicy("seaweedfs", name)),
        annotations: {
          "argocd.argoproj.io/sync-wave": "-1",
          "argocd.argoproj.io/sync-options": "Prune=false",
        },
      },
      spec: {
        accessModes: ["ReadWriteOnce"],
        storageClassName: NVME_STORAGE_CLASS,
        resources: { requests: { storage: Quantity.fromString(storage) } },
      },
    });
  }

  // 1Password secret for S3 credentials
  onePasswordSecret(
    chart,
    "seaweedfs-credentials-onepassword",
    "seaweedfs-s3-credentials",
    { name: "seaweedfs-s3-credentials", namespace: "seaweedfs" },
  );

  createSeaweedfsBackup(chart);

  onePasswordSecret(
    chart,
    "seaweedfs-filer-auth-onepassword",
    "zkvjvzfvj3zzhxq5pumebqdoiu",
    { name: FILER_AUTH_SECRET, namespace: "seaweedfs" },
  );

  // S3 API is tailnet-only (seaweedfs-s3.tailnet-1a49.ts.net). It is NOT exposed
  // on the public Cloudflare tunnel: the state bucket (homelab-tofu-state) and
  // llm-archive live on this gateway, and the only public consumer was an
  // out-of-cluster S3 client. In-cluster consumers (Caddy static sites, scout,
  // birmel, pokemon) use the in-cluster Service endpoint; public asset serving
  // (public.sjer.red) goes through the Caddy s3proxy, not this S3 API.
  //
  // All out-of-cluster S3 consumers have been migrated to the tailnet hostname:
  //   - CI deploy containers (pipeline since removed) used seaweedfs-s3.tailnet-1a49.ts.net
  //   - Operator dotfiles (~/.aws/config) use seaweedfs-s3.tailnet-1a49.ts.net
  //   - Tofu backends (homelab/src/tofu/*/backend.tf) use seaweedfs-s3.tailnet-1a49.ts.net
  //
  // Deployment note: removing this TunnelBinding triggers the Cloudflare tunnel operator's
  // finalizer to remove the ingress route from the shared tunnel. The CI pipeline provides a
  // fail-closed ordering guarantee via an explicit ArgoCD resource-deletion check
  // (wait-tunnel-binding-deletion step) that polls until this TunnelBinding returns 404 from
  // ArgoCD before the Cloudflare DNS Tofu apply runs. See scripts/ci/src/steps/argocd.ts
  // (waitForTunnelBindingDeletionStep) for the full implementation.
  createIngress(chart, "seaweedfs-s3-ingress", {
    namespace: "seaweedfs",
    service: "seaweedfs-s3",
    port: 8333,
    hosts: [tailnetService("seaweedfs-s3")],
    proxyClass: "heavy",
    // Anonymous "/" is a denied S3 ListBuckets (403); /status is the S3
    // gateway's unauthenticated health endpoint.
    probePath: "/status",
  });

  // ClusterIP service for the authenticated Filer UI gateway. The Helm chart
  // creates a headless service, which does not work with Tailscale ingress.
  // The raw Filer port remains available only to SeaweedFS components in this
  // namespace, so the external hostname and UI capabilities remain unchanged.
  new KubeService(chart, "seaweedfs-filer-ui-service", {
    metadata: {
      name: "seaweedfs-filer-ui",
      namespace: "seaweedfs",
      annotations: {
        "ignore-check.kube-linter.io/dangling-service":
          "Pods are managed by SeaweedFS Helm chart",
      },
    },
    spec: {
      type: "ClusterIP",
      selector: {
        "app.kubernetes.io/component": "filer",
        "app.kubernetes.io/name": "seaweedfs",
      },
      ports: [
        {
          name: "http",
          port: FILER_UPSTREAM_PORT,
          targetPort: IntOrString.fromNumber(FILER_GATEWAY_PORT),
        },
      ],
    },
  });

  new KubeNetworkPolicy(chart, "seaweedfs-filer-netpol", {
    metadata: {
      name: "seaweedfs-filer-netpol",
      namespace: "seaweedfs",
    },
    spec: {
      podSelector: {
        matchLabels: {
          "app.kubernetes.io/component": "filer",
          "app.kubernetes.io/name": "seaweedfs",
        },
      },
      policyTypes: ["Ingress"],
      ingress: [
        {
          // SeaweedFS master, volume, S3, and Filer pods retain their existing
          // internal protocol access, including raw HTTP and gRPC.
          from: [nsPeer("seaweedfs")],
        },
        // Tailscale can reach only the authenticated UI gateway.
        tailscaleIngressRule([FILER_GATEWAY_PORT]),
        // Prometheus retains metrics access and probes the public health
        // path on the same authenticated gateway used by Tailscale.
        prometheusIngressRule([9327, FILER_GATEWAY_PORT]),
      ],
    },
  });

  // Tailscale ingress for Filer web UI (internal only)
  createIngress(chart, "seaweedfs-filer-ingress", {
    namespace: "seaweedfs",
    service: "seaweedfs-filer-ui",
    port: FILER_UPSTREAM_PORT,
    hosts: [tailnetService("seaweedfs-filer")],
    probePath: "/health",
  });
}

export function createSeaweedfsApp(chart: Chart) {
  createSeaweedfsNamespace(chart);

  createSeaweedfsResources(chart);

  const seaweedfsValues: HelmValuesForChart<"seaweedfs"> = {
    global: {
      imagePullSecrets: "dockerhub-pull-seaweedfs",
      seaweedfs: {
        enableReplication: false,
        monitoring: {
          enabled: true,
          additionalLabels: {
            release: "prometheus",
          },
        },
      },
    },
    // Baseline requests (no limits) so the storage layer isn't BestEffort —
    // without them SeaweedFS is among the first evicted under memory pressure.
    // Values are 30d steady-state usage.
    master: {
      enabled: true,
      replicas: 1,
      garbageThreshold: 0.3, // GC when 30% of volume is garbage
      // Grow volumes to 30 GiB before rolling to a new one (SeaweedFS's own
      // upstream default). The chart defaults this to 1000 MB, which capped every
      // volume at 1 GiB and forced ~1 volume *slot* per GiB of data — 360 tiny
      // volumes for only 88 GiB — so the slot count (maxVolumes below) became
      // pinned to disk size and the store twice hit "No writable volumes" (HTTP
      // 500 on every PutObject needing a fresh volume), reding all static-site CI
      // deploys. Bigger volumes decouple the slot count from disk: the same data
      // now needs a few dozen slots, governed by actual bytes, not slot count.
      volumeSizeLimitMB: 30_000,
      // Measured p95 working set (7d, 2026-10-31) is 49Mi.
      resources: {
        requests: {
          cpu: "25m",
          memory: "64Mi",
        },
      },
      data: {
        type: "persistentVolumeClaim",
        size: Size.gibibytes(1).asString(),
        storageClass: NVME_STORAGE_CLASS,
      },
      logs: {
        type: "emptyDir",
      },
    },
    volume: {
      enabled: true,
      replicas: 1,
      // Measured p95 working set (7d, 2026-10-31) is 286Mi.
      resources: {
        requests: {
          cpu: "50m",
          memory: "320Mi",
        },
      },
      dataDirs: [
        {
          name: "data",
          type: "persistentVolumeClaim",
          // Aligned with the root-owned claim above (3072Gi) after the 3 TiB
          // expansion was verified live with unchanged claim bindings. This
          // changes the immutable volumeClaimTemplate, so the volume
          // component carries the one-time Force/Replace sync options below;
          // they are removed in a cleanup release once accepted.
          size: Size.gibibytes(3072).asString(),
          storageClass: NVME_STORAGE_CLASS,
          // Volume-slot cap. With master.volumeSizeLimitMB at 30 GiB, a full
          // volume holds 30 GiB, so the 3 TiB data PVC needs only ~100 full
          // volumes; this cap is headroom, not a disk-coupled limit — the real
          // governor is bytes on the data PVC, and disk fill is caught by the
          // PVCStorageHigh alert (>90%). The count still climbs (~34/week,
          // measured 2026-11-29 at 498/500) because legacy one-GiB-era volumes
          // and per-collection writable sets each hold a slot while carrying
          // little data, so the cap was raised from 500 to 1000 rather than
          // coupling it to disk size. Slot exhaustion (the failure mode that
          // reded CI twice) is alerted via the seaweedfs PrometheusRule
          // (SeaweedFSVolumeCreationFailing).
          maxVolumes: 1000,
        },
      ],
      // One-time replacement intent for the immutable claim-template change
      // above (see the expand-a-zfs-workload-volume how-to). Also reaches the
      // volume headless Service and ServiceMonitor; removed in a cleanup
      // release after the recreated StatefulSet is accepted on the original
      // claims.
      annotations: {
        "argocd.argoproj.io/sync-options": "Force=true,Replace=true",
      },
      // Configure the PVC for volume data
      idx: {
        type: "persistentVolumeClaim",
        size: Size.gibibytes(50).asString(),
        storageClass: NVME_STORAGE_CLASS,
      },
      idxVolMoveResources: {
        requests: {
          cpu: "10m",
          memory: "32Mi",
        },
      },
      logs: {
        type: "emptyDir",
      },
    },
    filer: {
      enabled: true,
      replicas: 1,
      // Measured p95 working set (7d, 2026-10-31) is 787Mi.
      resources: {
        requests: {
          cpu: "50m",
          memory: "896Mi",
        },
      },
      // One-time replacement intent for the immutable claim-template change
      // below; removed in a cleanup release after acceptance.
      annotations: {
        "argocd.argoproj.io/sync-options": "Force=true,Replace=true",
      },
      data: {
        type: "persistentVolumeClaim",
        // Aligned with the root-owned claim above (4Gi) after its expansion
        // was verified live with unchanged claim bindings.
        size: Size.gibibytes(4).asString(),
        storageClass: NVME_STORAGE_CLASS,
      },
      logs: {
        type: "emptyDir",
      },
      sidecars: [
        {
          name: "authenticated-gateway",
          image: firstPartyImageRecipe("caddy-s3proxy"),
          imagePullPolicy: "IfNotPresent",
          command: ["/bin/sh", "-c"],
          args: [
            'printf "%s" "$CADDY_CONFIG" > /tmp/Caddyfile && exec caddy run --config /tmp/Caddyfile --adapter caddyfile',
          ],
          ports: [{ name: "auth-ui", containerPort: FILER_GATEWAY_PORT }],
          env: [
            { name: "CADDY_CONFIG", value: FILER_GATEWAY_CONFIG },
            {
              name: "SEAWEEDFS_FILER_BASIC_HASH",
              valueFrom: {
                secretKeyRef: {
                  name: FILER_AUTH_SECRET,
                  key: "basic-hash",
                },
              },
            },
          ],
          volumeMounts: [{ name: "filer-gateway-tmp", mountPath: "/tmp" }],
          resources: {
            requests: { cpu: "5m", memory: "16Mi" },
            limits: { cpu: "100m", memory: "64Mi" },
          },
          securityContext: {
            runAsUser: 1000,
            runAsGroup: 1000,
            runAsNonRoot: true,
            readOnlyRootFilesystem: true,
            allowPrivilegeEscalation: false,
            privileged: false,
            capabilities: { drop: ["ALL"] },
          },
          livenessProbe: {
            httpGet: { path: "/health", port: FILER_GATEWAY_PORT },
            periodSeconds: 30,
          },
          readinessProbe: {
            httpGet: { path: "/health", port: FILER_GATEWAY_PORT },
            periodSeconds: 10,
          },
        },
      ],
      extraVolumes: `
- name: filer-gateway-tmp
  emptyDir: {}
`,
      // Enable S3 gateway on filer (used for internal filer operations)
      s3: {
        enabled: true,
        port: 8333,
      },
    },
    s3: {
      enabled: true,
      replicas: 1,
      enableAuth: true,
      existingConfigSecret: "seaweedfs-s3-credentials",
      // Measured p95 working set (7d, 2026-10-31) is 1.11Gi, 14d max 2.4Gi.
      resources: {
        requests: {
          cpu: "100m",
          memory: "1280Mi",
        },
      },
      logs: {
        type: "emptyDir",
      },
    },
  };

  return helmApplication(chart, {
    name: "seaweedfs",
    namespace: "seaweedfs",
    chart: "seaweedfs",
    repoUrl: "https://seaweedfs.github.io/seaweedfs/helm",
    targetRevision: versions.seaweedfs,
    valuesObject: seaweedfsValues,
    helm: {
      releaseName: "seaweedfs",
    },
    syncPolicy: {
      automated: {
        enabled: true,
        prune: true,
        selfHeal: true,
      },
      syncOptions: ["CreateNamespace=true"],
    },
  });
}
