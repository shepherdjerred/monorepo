import versions, {
  firstPartyImageRecipe,
} from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import type { Chart } from "cdk8s";
import { Size } from "cdk8s";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import type { OnePasswordItem } from "@shepherdjerred/homelab/cdk8s/generated/imports/onepassword.com.ts";
import { Schedule } from "@shepherdjerred/homelab/cdk8s/generated/imports/velero.io.ts";
import { ConfigMap, Namespace } from "cdk8s-plus-31";
import { stringify } from "yaml";
import { PVC_BACKUP_POLICY } from "@shepherdjerred/homelab/cdk8s/src/backup-policy/pvc-backup-policy.ts";
import type { HelmValuesForChart } from "@shepherdjerred/homelab/cdk8s/src/misc/typed-helm-parameters.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import { VELERO_SCHEDULES } from "@shepherdjerred/homelab/cdk8s/src/resources/velero/velero-schedules.ts";
import { backupMonitoringAnnotations } from "@shepherdjerred/ops-model/backup-policy.ts";
import { ERRORS_INGEST_ENDPOINT } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import {
  clusterNodesIngressRule,
  dnsEgressRule,
  kubernetesApiEgressRule,
  prometheusIngressRule,
  publicAddressPeer,
  tcp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { helmApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";
import { splitImagePin } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/image-pins.ts";

/**
 * The `backblaze-velero` item (OpenTofu `backblaze` stack): a key scoped to
 * the Velero bucket, with the AWS credentials file Velero mounts as `cloud`.
 */
export const BACKBLAZE_VELERO_ITEM_ID = "backblaze-velero";

/**
 * The `velero-backup-encryption` item: the generated age passphrase
 * (`passphrase`) that encrypts backup metadata and ZFS streams before they
 * leave the cluster. Backblaze negotiates only classical TLS, so nothing
 * readable, and no key, may cross that link. Losing it loses every
 * encrypted backup.
 */
export const VELERO_BACKUP_ENCRYPTION_ITEM_ID = "mgqhxdrty3k5yrqk75oyfddbea";

/**
 * The first-party plugin's encrypting object store and the environment
 * variable it and the ZFS snapshotter read the passphrase from
 * (`images/velero-plugin/object_store.go`, `age_stream.go`).
 */
export const AGE_OBJECT_STORE_PROVIDER = "sjer.red/age-s3";
export const AGE_PASSPHRASE_ENV = "VELERO_BACKUP_AGE_PASSPHRASE";

/** The encrypted storage location every schedule writes to. */
export const VELERO_STORAGE_LOCATION = "age";

/**
 * The plaintext storage location of backups taken before encryption. It is
 * kept, not default, so those backups restore and expire by their TTL; drop
 * it, with the legacy snapshot locations, once no Backup references it.
 */
export const LEGACY_VELERO_STORAGE_LOCATION = "default";

const VELERO_BACKUP_ENCRYPTION_SECRET = "velero-backup-encryption";

/**
 * Where Velero writes backup metadata and the openebs plugin writes ZFS
 * streams. Every storage and snapshot location must name the same bucket and
 * endpoint: the plugin's expiry sweep refuses to run otherwise. Backups taken
 * before the move to Backblaze were not copied.
 */
export const VELERO_OBJECT_STORE = {
  bucket: "sjerred-velero",
  region: "us-west-004",
  s3Url: "https://s3.us-west-004.backblazeb2.com",
} as const;

/** S3 and Backblaze B2 reject a multipart upload's 10,001st part. */
export const MULTIPART_UPLOAD_MAX_PARTS = 10_000;

/**
 * The multipart part size the openebs plugin streams `zfs send` output with.
 * A stream's size is unknown up front, so the part size alone bounds the
 * largest stream that can complete: 128 MiB allows 1.22 TiB, above a 1 TiB
 * volume, where 20 MiB failed every full stream past 195 GiB. Fewer
 * parts also cut per-object request load. The uploader buffers up to six
 * parts (five in flight plus one filling) in the Velero pod.
 */
export const ZFS_STREAM_PART_SIZE = Size.mebibytes(128);

/** The Velero namespace. */
export function createVeleroNamespaces(chart: Chart): void {
  new Namespace(chart, `velero-namespace`, {
    metadata: {
      name: `velero`,
      labels: {
        "pod-security.kubernetes.io/enforce": "privileged",
      },
    },
  });
}

/**
 * The cloud credentials the root renders beside the Application, which Velero
 * needs before it starts; the `velero-companion` chart renders the same object
 * under transition rendering and deploys before the upstream Application.
 */
export function createVeleroResources(chart: Chart): OnePasswordItem {
  // 1Password secret for cloud credentials (AWS/GCP/Azure)
  const cloudCredentials = onePasswordSecret(
    chart,
    "velero-cloud-credentials-onepassword",
    BACKBLAZE_VELERO_ITEM_ID,
    { name: "cloud-credentials", namespace: "velero" },
  );
  onePasswordSecret(
    chart,
    "velero-backup-encryption-onepassword",
    VELERO_BACKUP_ENCRYPTION_ITEM_ID,
    { name: VELERO_BACKUP_ENCRYPTION_SECRET, namespace: "velero" },
  );
  // Velero serves Prometheus metrics on 8085 and accepts ZFS backup/restore
  // streams from the host-network `openebs-zfs-localpv-node` DaemonSet on
  // 9011. Outbound it reaches the Kubernetes API, Backblaze B2 over public
  // HTTPS (443), and Errors ingest (7371) for plugin fault reporting.
  new KubeNetworkPolicy(chart, "velero-netpol", {
    metadata: {
      name: "velero-netpol",
      namespace: "velero",
    },
    spec: {
      podSelector: {},
      policyTypes: ["Ingress", "Egress"],
      ingress: [prometheusIngressRule([8085]), clusterNodesIngressRule([9011])],
      egress: [
        dnsEgressRule(),
        kubernetesApiEgressRule(),
        { to: [publicAddressPeer()], ports: [tcp(443)] },
        {
          to: [ERRORS_INGEST_ENDPOINT.peer()],
          ports: [ERRORS_INGEST_ENDPOINT.tcp()],
        },
      ],
    },
  });
  return cloudCredentials;
}

const OBJECT_STORE_CONFIG = {
  region: VELERO_OBJECT_STORE.region,
  s3Url: VELERO_OBJECT_STORE.s3Url,
  s3ForcePathStyle: "true",
} as const;

// Roll out readers first. Shared writes need an isolated native restore.
// Automatic retries additionally need the first expiry candidate review.
export function zfsRecoveryOptions(
  encrypted: boolean,
  rollout: { sharedWrites: boolean; retryExpired: boolean },
) {
  if (!encrypted) return {};
  return {
    encryption: "age",
    ...(rollout.sharedWrites && { chainMode: "shared-v2" }),
    ...(rollout.retryExpired && { expiryRetry: "ttl-v1" }),
  };
}

/**
 * A ZFS snapshot location. Encrypted ones stream under `zfspv-age/`; the
 * plaintext ones under `zfspv-incr/` hold only backups taken before
 * encryption, and are kept for those to restore and expire.
 */
function zfsSnapshotLocation(
  name: string,
  incrementalCount: number,
  encrypted: boolean,
) {
  return {
    name,
    provider: "openebs.io/zfspv-blockstore",
    config: {
      bucket: VELERO_OBJECT_STORE.bucket,
      incrBackupCount: incrementalCount.toString(),
      fullBackupPrefix: "zfspv-full",
      backupPathPrefix: encrypted ? "zfspv-age" : "zfspv-incr",
      namespace: "openebs",
      provider: "aws",
      ...OBJECT_STORE_CONFIG,
      prefix: "torvalds/zfs/",
      multiPartChunkSize: ZFS_STREAM_PART_SIZE.asString(),
      ...zfsRecoveryOptions(encrypted, {
        sharedWrites: false,
        retryExpired: false,
      }),
    },
  };
}

/**
 * The backup Schedules the root renders beside the Application. They are
 * custom resources of Velero's own CRDs, so under transition rendering the
 * `velero-schedules` chart renders the same objects and deploys after the
 * upstream Application.
 */
export function createVeleroSchedules(chart: Chart): void {
  const volumePolicies = PVC_BACKUP_POLICY.flatMap(
    ({ monthlySnapshotExclusionLabels: pvcLabels }) =>
      pvcLabels === undefined
        ? []
        : [{ conditions: { pvcLabels }, action: { type: "skip" } }],
  );
  // Velero checks the bound PVC labels before calling the snapshot plugin.
  // This keeps the PVC and workload metadata in the catalog and skips only
  // the volume data, even when Velero collects the PV via a related resource.
  const monthlyPolicy =
    volumePolicies.length === 0
      ? undefined
      : new ConfigMap(chart, "velero-monthly-volume-policy", {
          metadata: {
            name: "velero-monthly-volume-policy",
            namespace: "velero",
          },
          data: { "policy.yaml": stringify({ version: "v1", volumePolicies }) },
        });
  for (const scheduleConfig of VELERO_SCHEDULES) {
    const resourcePolicy =
      monthlyPolicy !== undefined && scheduleConfig.backupType === "monthly"
        ? { kind: "ConfigMap", name: monthlyPolicy.name }
        : undefined;
    new Schedule(chart, `${scheduleConfig.id}-v2`, {
      metadata: {
        name: scheduleConfig.name,
        namespace: "velero",
        // Never let an ArgoCD re-sync prune the backup schedules. Pruning
        // backup-class Velero resources while the controller is mid-teardown is
        // the re-deploy failure mode that produces orphan ZFS snapshots (see
        // decisions/2026-05-05_velero-orphan-snapshot-prevention.md, Option 2).
        annotations: {
          "argocd.argoproj.io/sync-options": "Prune=false",
          ...(resourcePolicy === undefined
            ? {}
            : { "argocd.argoproj.io/sync-wave": "1" }),
          ...backupMonitoringAnnotations(scheduleConfig.monitoring),
        },
      },
      spec: {
        schedule: scheduleConfig.cronSchedule,
        template: {
          snapshotVolumes: true,
          ...(resourcePolicy === undefined ? {} : { resourcePolicy }),
          labelSelector: {
            matchLabels: {
              "velero.io/backup": "enabled",
            },
          },
          storageLocation: VELERO_STORAGE_LOCATION,
          volumeSnapshotLocations: [scheduleConfig.snapshotLocation],
          ttl: scheduleConfig.ttl,
          metadata: {
            labels: {
              "backup-type": scheduleConfig.backupType,
            },
          },
        },
      },
    });
  }
}

export function createVeleroApp(chart: Chart) {
  createVeleroNamespaces(chart);

  const cloudCredentials = createVeleroResources(chart);
  createVeleroSchedules(chart);

  const veleroPin = splitImagePin("velero/velero");

  const veleroValues: HelmValuesForChart<"velero"> = {
    image: {
      tag: veleroPin.tag,
      imagePullSecrets: ["dockerhub-pull-velero"],
    },
    // Velero configuration
    metrics: {
      serviceMonitor: {
        enabled: true,
        additionalLabels: {
          release: "prometheus",
        },
      },
    },
    // Request (no limits) at the 14d p95 working set to 2026-11-08 (1.01Gi;
    // RSS 0.96Gi), so the controller is not the first eviction candidate. A
    // ZFS stream's part pool adds up to 6 × ZFS_STREAM_PART_SIZE above it
    // (max 1.82Gi); with no limit, that burst uses free node memory.
    resources: {
      requests: {
        cpu: "100m",
        memory: "1152Mi",
      },
    },
    upgradeJobResources: {
      requests: {
        cpu: "10m",
        memory: "64Mi",
      },
    },
    configuration: {
      backupStorageLocation: [
        {
          name: VELERO_STORAGE_LOCATION,
          bucket: VELERO_OBJECT_STORE.bucket,
          default: true,
          provider: AGE_OBJECT_STORE_PROVIDER,
          prefix: "torvalds/age/backups/",
          config: OBJECT_STORE_CONFIG,
        },
        {
          name: LEGACY_VELERO_STORAGE_LOCATION,
          bucket: VELERO_OBJECT_STORE.bucket,
          default: false,
          provider: "aws",
          // Deliberately a literal, NOT misc/nodes.ts's PROD_NODE_HOSTNAME:
          // this is a historical object prefix (cluster-global in practice),
          // kept so every bucket Velero has used shares one layout.
          prefix: "torvalds/backups/",
          config: OBJECT_STORE_CONFIG,
        },
      ],
      volumeSnapshotLocation: [
        ...VELERO_SCHEDULES.map((schedule) =>
          zfsSnapshotLocation(
            schedule.snapshotLocation,
            schedule.incrementalCount,
            true,
          ),
        ),
        zfsSnapshotLocation("zfspv-incr", 15, false),
        ...VELERO_SCHEDULES.map((schedule) =>
          zfsSnapshotLocation(
            schedule.legacySnapshotLocation,
            schedule.incrementalCount,
            false,
          ),
        ),
      ],
      // The plugins run as the server's children and inherit this; it never
      // reaches the node agent or any other pod.
      extraEnvVars: [
        {
          name: "ERRORS_DSN",
          value:
            "http://16d9bbdb84cc470cb4e7cb0de5cf0f93@errors-ingest.errors.svc.cluster.local:7371/46",
        },
        {
          name: AGE_PASSPHRASE_ENV,
          valueFrom: {
            secretKeyRef: {
              name: VELERO_BACKUP_ENCRYPTION_SECRET,
              key: "passphrase",
            },
          },
        },
      ],
    },
    credentials: {
      existingSecret: cloudCredentials.name,
    },
    kubectl: {
      image: {
        repository: "bitnamilegacy/kubectl",
        tag: versions["bitnamilegacy/kubectl"],
      },
    },
    podSecurityContext: { fsGroup: 65_532 },
    initContainers: [
      {
        name: "velero-plugin-for-aws",
        image: `velero/velero-plugin-for-aws:${versions["velero/velero-plugin-for-aws"]}`,
        resources: {
          requests: {
            cpu: "10m",
            memory: "32Mi",
          },
        },
        volumeMounts: [
          {
            mountPath: "/target",
            name: "plugins",
          },
        ],
      },
      {
        name: "velero-plugin-openebs",
        image: firstPartyImageRecipe("velero-plugin"),
        resources: {
          requests: {
            cpu: "10m",
            memory: "32Mi",
          },
        },
        securityContext: {
          runAsNonRoot: true,
          runAsUser: 65_532,
          runAsGroup: 65_532,
          allowPrivilegeEscalation: false,
          capabilities: { drop: ["ALL"] },
        },
        volumeMounts: [
          {
            mountPath: "/target",
            name: "plugins",
          },
        ],
      },
    ],
  };

  return helmApplication(chart, {
    name: "velero",
    namespace: "velero",
    chart: "velero",
    // https://velero-io.github.io/helm-chart/index.yaml
    repoUrl: "https://velero-io.github.io/helm-chart",
    targetRevision: versions.velero,
    // `image.digest` is commented out in upstream values.yaml, so the generated
    // type omits it.
    uncheckedValuesObject: {
      ...veleroValues,
      image: {
        ...veleroValues.image,
        digest: veleroPin.digest,
      },
    },
    helm: {
      releaseName: "velero",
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
