import type { Chart } from "cdk8s";
import { tailnetService } from "homelab/src/platform-model.ts";
import { Size } from "cdk8s";
import {
  KubePersistentVolumeClaim,
  Quantity,
} from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import {
  getPvcBackupLabels,
  getPvcBackupPolicy,
} from "@shepherdjerred/homelab/cdk8s/src/backup-policy/pvc-backup-policy.ts";
import { createIngress } from "@shepherdjerred/homelab/cdk8s/src/misc/tailscale.ts";
import { NVME_STORAGE_CLASS } from "@shepherdjerred/homelab/cdk8s/src/misc/storage/storage-classes.ts";
import { createLokiNetworkPolicies } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/observability/loki-network-policies.ts";
import type { HelmValuesForChart } from "@shepherdjerred/homelab/cdk8s/src/misc/typed-helm-parameters.ts";
import { CI_NODE_TOLERATION } from "@shepherdjerred/homelab/cdk8s/src/misc/nodes.ts";
import { ConfigMap } from "cdk8s-plus-31";
import { helmApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";

// Loki alerting rules for Kubernetes events
// Note: Go template syntax escaped for Helm compatibility ({{ "{{" }} ... {{ "}}" }})
const kubernetesEventsAlertRules = `
groups:
  - name: kubernetes-events
    rules:
      - alert: KubernetesWarningEvent
        expr: |
          sum by (namespace, kind, name, reason) (
            count_over_time({app="kubernetes-events", type="Warning"} [5m])
          ) > 0
        for: 0m
        labels:
          severity: warning
        annotations:
          summary: "Kubernetes Warning event: {{ "{{" }} $labels.reason {{ "}}" }}"
          description: "Warning event for {{ "{{" }} $labels.kind {{ "}}" }}/{{ "{{" }} $labels.name {{ "}}" }} in namespace {{ "{{" }} $labels.namespace {{ "}}" }}. Reason: {{ "{{" }} $labels.reason {{ "}}" }}. Count: {{ "{{" }} $value {{ "}}" }} in last 5 minutes."
      - alert: KubernetesFailedScheduling
        expr: |
          sum by (namespace, name) (
            count_over_time({app="kubernetes-events", reason="FailedScheduling"} [10m])
          ) > 0
        for: 5m
        labels:
          severity: warning
        annotations:
          summary: "Pod scheduling failure"
          description: "Pod {{ "{{" }} $labels.name {{ "}}" }} in namespace {{ "{{" }} $labels.namespace {{ "}}" }} failed to schedule. Check node resources and taints."
      - alert: KubernetesImagePullFailure
        expr: |
          sum by (namespace, name) (
            count_over_time({app="kubernetes-events", reason=~"Failed|ErrImagePull|ImagePullBackOff"} |~ "(?i)(pull|image)" [10m])
          ) > 0
        for: 5m
        labels:
          severity: warning
        annotations:
          summary: "Image pull failure"
          description: "Failed to pull image for {{ "{{" }} $labels.name {{ "}}" }} in namespace {{ "{{" }} $labels.namespace {{ "}}" }}."
      - alert: KubernetesOOMKilled
        expr: |
          count_over_time({app="kubernetes-events", reason="OOMKilled"} [15m]) > 0
        for: 0m
        labels:
          severity: warning
        annotations:
          summary: "Container OOMKilled"
          description: "A container was killed due to out of memory. Check memory limits."
      - alert: KubernetesCrashLoopBackOff
        expr: |
          sum by (namespace, name) (
            count_over_time({app="kubernetes-events", reason="BackOff"} |~ "(?i)crash" [15m])
          ) > 2
        for: 5m
        labels:
          severity: warning
        annotations:
          summary: "Container in CrashLoopBackOff"
          description: "Container {{ "{{" }} $labels.name {{ "}}" }} in namespace {{ "{{" }} $labels.namespace {{ "}}" }} is in CrashLoopBackOff."
      - alert: KubernetesVolumeFailure
        expr: |
          sum by (namespace, name, reason) (
            count_over_time({app="kubernetes-events", reason=~"FailedAttachVolume|FailedMount|FailedBinding"} [10m])
          ) > 0
        for: 5m
        labels:
          severity: warning
        annotations:
          summary: "Volume operation failed"
          description: "Volume failure for {{ "{{" }} $labels.name {{ "}}" }} in namespace {{ "{{" }} $labels.namespace {{ "}}" }}. Reason: {{ "{{" }} $labels.reason {{ "}}" }}."
      - alert: KubernetesNodeNotReady
        expr: |
          count_over_time({app="kubernetes-events", kind="Node", reason=~"NodeNotReady|NodeNotSchedulable"} [5m]) > 0
        for: 0m
        labels:
          severity: critical
        annotations:
          summary: "Node not ready"
          description: "A Kubernetes node is not ready or not schedulable."
      - alert: KubernetesHighEventRate
        expr: |
          sum(count_over_time({app="kubernetes-events", type="Warning"} [5m])) > 50
        for: 10m
        labels:
          severity: warning
        annotations:
          summary: "High rate of Kubernetes warning events"
          description: "More than 50 warning events in the last 5 minutes ({{ "{{" }} $value {{ "}}" }} events). This may indicate a cluster issue."
`;

// Loki alerting rules for Home Assistant logs
// Note: Go template syntax escaped for Helm compatibility ({{ "{{" }} ... {{ "}}" }})
const lokiAlertRules = `
groups:
  - name: homeassistant-logs
    rules:
      - alert: HomeAssistantErrorLogs
        expr: |
          sum by (app) (
            count_over_time({app="homeassistant"} |~ "(?i)(error|exception|failed|failure)" [5m])
          ) > 10
        for: 5m
        labels:
          severity: warning
        annotations:
          summary: "Home Assistant error logs detected"
          description: "Home Assistant has logged {{ "{{" }} $value {{ "}}" }} errors in the last 5 minutes."
          runbook_url: "${tailnetService("grafana").origin}/explore?schemaVersion=1&panes=%7B%22v1d%22:%7B%22datasource%22:%22loki%22,%22queries%22:%5B%7B%22refId%22:%22A%22,%22expr%22:%22%7Bapp%3D%5C%22homeassistant%5C%22%7D%20%7C~%20%5C%22(?i)(error%7Cexception%7Cfailed%7Cfailure)%5C%22%22%7D%5D%7D%7D"
      - alert: HomeAssistantWarningLogs
        expr: |
          sum by (app) (
            count_over_time({app="homeassistant"} |~ "(?i)warning" [5m])
          ) > 50
        for: 10m
        labels:
          severity: info
        annotations:
          summary: "Home Assistant warning logs elevated"
          description: "Home Assistant has logged {{ "{{" }} $value {{ "}}" }} warnings in the last 5 minutes."
      - alert: HomeAssistantIntegrationFailed
        expr: |
          count_over_time({app="homeassistant"} |~ "(?i)(setup failed|integration .* failed|unable to set up)" [10m]) > 0
        for: 5m
        labels:
          severity: warning
        annotations:
          summary: "Home Assistant integration setup failed"
          description: "A Home Assistant integration failed to set up. Check logs for details."
          runbook_url: "${tailnetService("grafana").origin}/explore?schemaVersion=1&panes=%7B%22v1d%22:%7B%22datasource%22:%22loki%22,%22queries%22:%5B%7B%22refId%22:%22A%22,%22expr%22:%22%7Bapp%3D%5C%22homeassistant%5C%22%7D%20%7C~%20%5C%22(?i)(setup%20failed%7Cintegration%20.*%20failed%7Cunable%20to%20set%20up)%5C%22%22%7D%5D%7D%7D"
`;

// Loki alerting rules for TaskNotes logs
// Note: Go template syntax escaped for Helm compatibility ({{ "{{" }} ... {{ "}}" }})
const tasknotesAlertRules = `
groups:
  - name: tasknotes-logs
    rules:
      - alert: TasknotesErrorLogs
        expr: |
          sum by (container) (
            count_over_time({namespace="tasknotes"} |~ "(?i)(error|exception|failed|failure)" [5m])
          ) > 5
        for: 5m
        labels:
          severity: warning
        annotations:
          summary: "TaskNotes error logs detected"
          description: "TaskNotes container {{ "{{" }} $labels.container {{ "}}" }} has logged {{ "{{" }} $value {{ "}}" }} errors in the last 5 minutes."
`;

// Loki alerting rules for golink's userspace Tailscale sidecar.
// "node not found" indicates the persisted Tailscale state in
// Secret/golink-tailscale-state references a deleted/expired tailnet node —
// delete Secret/golink-tailscale-state in namespace golink and restart the pod
// so containerboot re-authenticates via TS_AUTHKEY.
const golinkAlertRules = `
groups:
  - name: golink-tsnet
    rules:
      - alert: GolinkTsnetNodeNotFound
        expr: |
          sum(count_over_time({namespace="golink"} |= "node not found" [10m])) > 5
        for: 10m
        labels:
          severity: critical
        annotations:
          summary: "golink tailscale device is unregistered from the tailnet"
          description: "golink is logging 'PollNetMap: initial fetch failed 404: node not found' ({{ "{{" }} $value {{ "}}" }} matches in 10m). The persisted Tailscale node was deleted/expired; delete Secret/golink-tailscale-state in namespace golink and restart Deployment/golink."
      - alert: GolinkAuthkeyIgnored
        expr: |
          count_over_time({namespace="golink"} |~ "Ignoring authkey" [10m]) > 0
        for: 5m
        labels:
          severity: critical
        annotations:
          summary: "golink ignored its TS_AUTHKEY on boot"
          description: "containerboot found persisted state in Secret/golink-tailscale-state and skipped re-auth. If followed by 'node not found' loops, delete Secret/golink-tailscale-state in namespace golink and restart Deployment/golink."
      - alert: GolinkErrorLogs
        expr: |
          sum(count_over_time({namespace="golink"} |~ "(?i)(error|panic|fatal)" [10m])) > 20
        for: 10m
        labels:
          severity: warning
        annotations:
          summary: "golink error log volume elevated"
          description: "{{ "{{" }} $value {{ "}}" }} error/panic/fatal log lines in 10m."
`;

// Version compatibility is independent of unwind capacity and session health.
// Unwind-table exhaustion is detected from the profiler's own rejection log.
const alloyAlertRules = `
groups:
  - name: alloy-profiling-coverage
    rules:
      - alert: AlloyUnsupportedGoVersion
        expr: |
          sum by (namespace, pod) (
            count_over_time({namespace="alloy", container="alloy"} |= "unsupported Go version" [1h])
          ) > 0
        for: 5m
        labels:
          severity: warning
        annotations:
          summary: "Alloy cannot profile an unsupported Go executable"
          description: "The embedded profiler rejected a Go version. Coverage is partial even when sessions succeed. An unwind-table restart does not repair version support; verify a supported upstream profiler release."
      - alert: AlloyUnwindInfoArrayFull
        expr: |
          sum by (namespace, pod, node_name) (
            count_over_time({namespace="alloy", container="alloy"} |= "unwind info array full" [15m])
          ) > 0
        for: 5m
        labels:
          severity: warning
        annotations:
          summary: "Alloy rejected executables because its unwind table is full"
          description: "The profiler on {{ "{{" }} $labels.node_name {{ "}}" }} logged 'unwind info array full' and is skipping new executables. Capture diagnostics and recover only that node's profiler after verifying its peer. Map scale does not increase this table."
`;

// filer.backup retries a failed Backblaze write on the same event without
// advancing its checkpoint, and the filer's send metric cannot see that.
// glog writes errors as "E<mmdd> ...", so sustained error lines are the
// direct signal that SeaweedFS objects are not reaching Backblaze.
const seaweedfsBackupAlertRules = `
groups:
  - name: seaweedfs-backup-logs
    rules:
      - alert: SeaweedFSBackupSinkErrors
        expr: |
          sum(
            count_over_time({namespace="seaweedfs", container="filer-backup"} |~ "^E[0-9]{4} " [15m])
          ) > 0
        for: 30m
        labels:
          severity: warning
        annotations:
          summary: "filer.backup keeps failing to write SeaweedFS objects to Backblaze"
          description: "The seaweedfs-backup container has logged errors for 45 minutes. Failed objects are retried without advancing the checkpoint, so they are missing from the Backblaze seaweedfs-backups bucket until the error clears."
`;

/** The ConfigMap Loki's ruler mounts for every repo-owned log alert. */
export function createLokiAlertRules(chart: Chart): ConfigMap {
  return new ConfigMap(chart, "loki-alert-rules", {
    metadata: {
      name: "loki-alert-rules",
      namespace: "loki",
    },
    data: {
      "homeassistant-rules.yaml": lokiAlertRules,
      "kubernetes-events-rules.yaml": kubernetesEventsAlertRules,
      "tasknotes-rules.yaml": tasknotesAlertRules,
      "golink-rules.yaml": golinkAlertRules,
      "alloy-rules.yaml": alloyAlertRules,
      "seaweedfs-backup-rules.yaml": seaweedfsBackupAlertRules,
    },
  });
}

/** Objects the root renders beside the Application; the `loki-companion` companion chart renders the same objects under transition rendering. */
export function createLokiResources(chart: Chart): void {
  // Adopt and expand the existing claim before changing the immutable Helm
  // claim template. Preserve its name and binding; the root release owns quota
  // changes, while Loki continues mounting the same dataset.
  new KubePersistentVolumeClaim(chart, "storage-loki-0-capacity", {
    metadata: {
      name: "storage-loki-0",
      namespace: "loki",
      labels: getPvcBackupLabels(getPvcBackupPolicy("loki", "storage-loki-0")),
      annotations: {
        "argocd.argoproj.io/sync-wave": "-1",
        "argocd.argoproj.io/sync-options": "Prune=false",
      },
    },
    spec: {
      accessModes: ["ReadWriteOnce"],
      storageClassName: NVME_STORAGE_CLASS,
      resources: { requests: { storage: Quantity.fromString("768Gi") } },
    },
  });

  createIngress(chart, "loki-ingress", {
    namespace: "loki",
    service: "loki",
    port: 3100,
    hosts: [tailnetService("loki")],
    proxyClass: "medium",
    // Loki returns 404 at "/"; its readiness endpoint is /ready.
    probePath: "/ready",
  });

  createLokiNetworkPolicies(chart);
}

export function createLokiApp(chart: Chart) {
  createLokiResources(chart);

  const rulesConfigMap = createLokiAlertRules(chart);

  const lokiValues: HelmValuesForChart<"loki"> = {
    deploymentMode: "SingleBinary",
    singleBinary: {
      replicas: 1,
      // Memory request: measured p95 working set (2.08Gi over 14d to
      // 2026-11-08); the limit covers the 2.4Gi peak.
      resources: {
        requests: {
          cpu: "250m",
          memory: "2176Mi",
        },
        limits: {
          cpu: "4",
          memory: "6Gi",
        },
      },
      persistence: {
        storageClass: NVME_STORAGE_CLASS,
        // Keep the immutable StatefulSet claim template at its existing size
        // while the explicit root-owned claim above expands; template sizes stay
        // unchanged in the volume-expansion release.
        size: Size.gibibytes(128).asString(),
        labels: {
          "velero.io/backup": "disabled",
          "velero.io/exclude-from-backup": "true",
        },
      },
      extraVolumes: [
        {
          name: "alert-rules",
          configMap: {
            name: rulesConfigMap.name,
          },
        },
      ],
      extraVolumeMounts: [
        {
          name: "alert-rules",
          mountPath: "/etc/loki/rules/fake", // 'fake' is the tenant name when auth is disabled
          readOnly: true,
        },
      ],
    },
    // Disable scalable targets - they require object storage
    read: { replicas: 0 },
    write: { replicas: 0 },
    backend: { replicas: 0 },
    // The chart derives memcached pod resources from allocated* (request ≈ 1.2×).
    // Chart defaults are 8Gi/500m for chunks and 500m CPU for results; 30d peaks
    // are 3.6Gi fill / ~10m CPU, so halve the chunk cache and trim CPU.
    chunksCache: {
      allocatedMemory: 4096,
      allocatedCPU: "100m",
    },
    resultsCache: {
      allocatedMemory: 256,
      allocatedCPU: "100m",
    },
    gateway: {
      resources: {
        requests: { cpu: "10m", memory: "64Mi" },
      },
      // The chart defaults gateway pods to REQUIRED hostname anti-affinity,
      // and torvalds is the only prod node: a RollingUpdate surge pod can
      // never schedule next to the live one, deadlocking every rollout (the
      // stuck ReplicaSet held loki Degraded for 20h on 2026-08-11). Helm
      // replaces lists on merge, so an empty rule list clears the constraint
      // and rollouts co-schedule. (Recreate was rejected live: the existing
      // Deployment keeps API-defaulted rollingUpdate params, which Recreate
      // forbids; a null override is stripped by cdk8s synthesis.)
      affinity: {
        podAntiAffinity: { requiredDuringSchedulingIgnoredDuringExecution: [] },
      },
    },
    sidecar: {
      resources: {
        requests: { cpu: "10m", memory: "128Mi" },
      },
    },
    memcachedExporter: {
      resources: {
        requests: { cpu: "10m", memory: "64Mi" },
      },
    },
    loki: {
      commonConfig: {
        replication_factor: 1,
      },
      auth_enabled: false,
      pattern_ingester: {
        enabled: true,
      },
      limits_config: {
        retention_period: "90d",
        allow_structured_metadata: true, // Required for OTLP ingestion
      },
      // retention_period alone deletes nothing: retention only applies when
      // the compactor has retention_enabled. Without this block the PVC grew
      // unbounded (97.8 GiB with 200-day-old logs still queryable).
      // SingleBinary runs the compactor in-process (target all), so config
      // alone enables compaction and retention.
      compactor: {
        working_directory: "/var/loki/compactor", // Loki default; on the SingleBinary PVC
        compaction_interval: "10m",
        retention_enabled: true,
        retention_delete_delay: "2h",
        retention_delete_worker_count: 150,
        delete_request_store: "filesystem",
      },
      storage: {
        type: "filesystem",
      },
      schemaConfig: {
        configs: [
          {
            from: "2025-01-01",
            object_store: "filesystem",
            store: "tsdb",
            schema: "v13",
            index: {
              prefix: "index_",
              period: "24h",
            },
          },
        ],
      },
      // Ruler configuration for alerting (structuredConfig merges with templated config)
      structuredConfig: {
        pattern_ingester: {
          // The default 5,000-line tee batch exceeded the pattern gRPC
          // receiver's 4 MiB limit (observed 5.15 MiB). Bound batches instead
          // of relaxing the receiver limit; raw-log ingestion is unaffected.
          tee_config: { batch_size: 500 },
        },
        ruler: {
          alertmanager_url:
            "http://prometheus-kube-prometheus-alertmanager.prometheus:9093",
          enable_api: true,
          enable_alertmanager_v2: true,
          storage: {
            type: "local",
            local: {
              directory: "/etc/loki/rules",
            },
          },
        },
      },
    },
    // Enable ruler component
    ruler: {
      enabled: true,
      directories: {
        fake: "/etc/loki/rules/fake", // 'fake' is the tenant name when auth is disabled
      },
    },
    minio: {
      enabled: false,
    },
    // The canary is a per-node DaemonSet verifying the log path end-to-end;
    // it must cover the tainted CI node too (its pre-taint pod there raised
    // KubeDaemonSetMisScheduled).
    lokiCanary: {
      tolerations: [CI_NODE_TOLERATION],
      resources: {
        requests: { cpu: "10m", memory: "64Mi" },
      },
    },
  };

  return helmApplication(chart, {
    name: "loki",
    namespace: "loki",
    // ServerSideApply=true enables Argo CD's server-side diff by default, which
    // dry-run applies StatefulSet/loki without honoring ignoreDifferences on
    // /spec/volumeClaimTemplates and leaves loki in ComparisonError. Client-side
    // diff honors the ignored immutable template path while sync still uses
    // server-side apply.
    metadata: {
      annotations: {
        "argocd.argoproj.io/compare-options": "ServerSideDiff=false",
      },
    },
    chart: "loki",
    // https://github.com/grafana/loki/tree/main/production/helm/loki
    repoUrl: "https://grafana.github.io/helm-charts",
    targetRevision: versions.loki,
    valuesObject: lokiValues,
    // StatefulSet volume-claim templates are immutable after creation, and
    // Kubernetes defaults fields inside the live template. PVC backup labels
    // are enforced on the created claims by the cluster-wide admission
    // policy. Keep ArgoCD from comparing or patching this immutable field.
    ignoreDifferences: [
      {
        group: "apps",
        kind: "StatefulSet",
        name: "loki",
        namespace: "loki",
        jsonPointers: ["/spec/volumeClaimTemplates"],
      },
    ],
    syncPolicy: {
      automated: { enabled: true, selfHeal: true },
      syncOptions: [
        "CreateNamespace=true",
        "ServerSideApply=true",
        "RespectIgnoreDifferences=true",
      ],
    },
  });
}
