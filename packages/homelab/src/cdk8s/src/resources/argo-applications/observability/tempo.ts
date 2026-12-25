import type { Chart } from "cdk8s";
import { Size } from "cdk8s";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import type { OnePasswordItem } from "@shepherdjerred/homelab/cdk8s/generated/imports/onepassword.com.ts";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import { NVME_STORAGE_CLASS } from "@shepherdjerred/homelab/cdk8s/src/misc/storage/storage-classes.ts";
import {
  dnsEgressRule,
  grafanaPeer,
  intraNamespaceRule,
  nsPeer,
  prometheusServerPeer,
  seaweedfsEgress,
  tcp,
  tempoPeer,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { seaweedfsS3 } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";
import { PROMETHEUS_GATEWAY_PORT } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/observability/monitoring-auth-gateways.ts";
import type { HelmValuesForChart } from "@shepherdjerred/homelab/cdk8s/src/misc/typed-helm-parameters.ts";
import { escapeHelmGoTemplate } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/shared.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import { tempoLocalBlockCleanup } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/observability/tempo-local-block-cleanup.ts";
import { helmApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";

const MAX_TRACE_BYTES = 50_000_000;
const MAX_COMPACTED_BLOCK_BYTES = 67_108_864; // 64 MiB (Tempo default is 100 GiB)
const PARQUET_ROW_GROUP_SIZE_BYTES = 16_000_000; // 16 MB (Tempo default is 100 MB)
const TEMPO_S3_BUCKET = "tempo-traces";
const TEMPO_S3_ENDPOINT = new URL(seaweedfsS3.endpoint).host;

// This chart exposes distributor settings through its configuration template.
// Keep attributes whole within the existing trace cap: Tempo's default 2KiB
// truncation cuts JSON messages and vectors into invalid, incomplete bodies.
const TEMPO_CONFIG_TEMPLATE = escapeHelmGoTemplate(`
memberlist:
  cluster_label: "{{ .Release.Name }}.{{ .Release.Namespace }}"
multitenancy_enabled: {{ .Values.tempo.multitenancyEnabled }}
usage_report:
  reporting_enabled: {{ .Values.tempo.reportingEnabled }}
compactor:
  compaction:
    block_retention: {{ .Values.tempo.retention }}
    max_block_bytes: ${MAX_COMPACTED_BLOCK_BYTES.toString()}
distributor:
  max_attribute_bytes: ${MAX_TRACE_BYTES.toString()}
  receivers:
    {{- toYaml .Values.tempo.receivers | nindent 4 }}
ingester:
  {{- toYaml .Values.tempo.ingester | nindent 2 }}
server:
  {{- toYaml .Values.tempo.server | nindent 2 }}
storage:
  {{- toYaml .Values.tempo.storage | nindent 2 }}
querier:
  {{- toYaml .Values.tempo.querier | nindent 2 }}
query_frontend:
  {{- toYaml .Values.tempo.queryFrontend | nindent 2 }}
overrides:
  {{- toYaml .Values.tempo.overrides | nindent 2 }}
{{- if .Values.tempo.metricsGenerator.enabled }}
metrics_generator:
  processor:
    {{- toYaml .Values.tempo.metricsGenerator.processor | nindent 4 }}
  {{- if .Values.tempo.metricsGenerator.registry }}
  registry:
    {{- toYaml .Values.tempo.metricsGenerator.registry | nindent 4 }}
  {{- end }}
  storage:
    path: {{ .Values.tempo.metricsGenerator.storage.path | quote }}
    remote_write:
      {{- if .Values.tempo.metricsGenerator.storage.remote_write }}
      {{- toYaml .Values.tempo.metricsGenerator.storage.remote_write | nindent 6 }}
      {{- else }}
      - url: {{ .Values.tempo.metricsGenerator.remoteWriteUrl }}
      {{- end }}
  traces_storage:
    path: {{ .Values.tempo.metricsGenerator.traces_storage.path | quote }}
{{- end }}
`);

/**
 * Large LLM span body attributes kept whole by `max_attribute_bytes` (OTel
 * GenAI + Codex tool keys). Storing them as
 * vParquet5 dedicated `blob` columns uses dictionary-less zstd compression so
 * high-cardinality JSON bodies cannot blow up the shared `Attrs.Value`
 * `RLE_DICTIONARY` page during compaction or search.
 */
const LLM_BLOB_ATTRIBUTE_NAMES = [
  "gen_ai.input.messages",
  "gen_ai.output.messages",
  "gen_ai.system_instructions",
  "gen_ai.input.tools",
  "gen_ai.tool.stdout",
  "gen_ai.tool.stderr",
] as const;

/** Objects the root renders beside the Application; the `tempo-companion` companion chart renders the same objects under transition rendering. */
export function createTempoResources(chart: Chart): {
  monitoringAuth: OnePasswordItem;
  seaweedfsS3Secret: OnePasswordItem;
} {
  new KubeNetworkPolicy(chart, "tempo-netpol", {
    metadata: {
      name: "tempo-netpol",
      namespace: "tempo",
    },
    spec: {
      podSelector: tempoPeer().podSelector,
      policyTypes: ["Ingress", "Egress"],
      ingress: [
        intraNamespaceRule(),
        {
          from: [nsPeer("alloy-gateway")],
          ports: [tcp(4318)],
        },
        {
          from: [
            prometheusServerPeer(),
            grafanaPeer(),
            nsPeer("alert-dashboard"),
            {
              ...nsPeer("temporal"),
              podSelector: { matchLabels: { component: "infra-worker" } },
            },
          ],
          ports: [tcp(3200)],
        },
      ],
      egress: [
        dnsEgressRule(),
        { to: [{ podSelector: {} }] },
        {
          to: [prometheusServerPeer()],
          ports: [tcp(PROMETHEUS_GATEWAY_PORT)],
        },
        seaweedfsEgress(),
      ],
    },
  });

  const monitoringAuth = onePasswordSecret(
    chart,
    "tempo-monitoring-auth-onepassword",
    "gnx5xq5rrsdlncvajjc4i577gm",
    { name: "tempo-monitoring-api-auth", namespace: "tempo" },
  );
  const seaweedfsS3Secret = seaweedfsS3.item(
    chart,
    "tempo-seaweedfs-s3-onepassword",
    "tempo-seaweedfs-s3",
    "tempo",
  );
  return { monitoringAuth, seaweedfsS3Secret };
}

/**
 * Creates Grafana Tempo for distributed tracing.
 * Receives traces over the OTLP protocol.
 * Deployed in SingleBinary mode suitable for homelab scale.
 */
export function createTempoApp(chart: Chart) {
  const { monitoringAuth, seaweedfsS3Secret } = createTempoResources(chart);

  // Tempo values - SingleBinary mode with OTLP receiver enabled
  const tempoValues: HelmValuesForChart<"tempo"> = {
    config: TEMPO_CONFIG_TEMPLATE,
    tempo: {
      // Enable OTLP receivers for trace ingestion
      receivers: {
        otlp: {
          protocols: {
            grpc: {
              endpoint: "0.0.0.0:4317",
            },
            http: {
              endpoint: "0.0.0.0:4318",
            },
          },
        },
      },
      // Retention configuration: 7 days of compacted vParquet5 blocks stored
      // in the SeaweedFS S3 `tempo-traces` bucket (~25 GiB/day LLM trace
      // volume, ~175 GiB steady state), keeping the local PVC strictly for WAL
      // and metrics-generator state.
      retention: "168h",
      // Store trace blocks in SeaweedFS S3 using vParquet5 with smaller row
      // groups and dictionary-less `blob` dedicated columns for large LLM body
      // attributes so compaction and search stay bounded inside the 4 GiB
      // container limit while keeping block storage off the local NVMe PVC.
      storage: {
        trace: {
          backend: "s3",
          s3: {
            bucket: TEMPO_S3_BUCKET,
            endpoint: TEMPO_S3_ENDPOINT,
            region: seaweedfsS3.region,
            access_key: "${AWS_ACCESS_KEY_ID}",
            secret_key: "${AWS_SECRET_ACCESS_KEY}",
            insecure: true,
            forcepathstyle: true,
          },
          wal: { path: "/var/tempo/wal" },
          block: {
            version: "vParquet5",
            parquet_row_group_size_bytes: PARQUET_ROW_GROUP_SIZE_BYTES,
            parquet_dedicated_columns: LLM_BLOB_ATTRIBUTE_NAMES.map((name) => ({
              name,
              scope: "span",
              type: "string",
              options: ["blob"],
            })),
          },
        },
      },
      // The single binary shares its memory limit with ingestion. Bound search
      // fanout so wide trace searches leave room for ingestion and WAL replay.
      queryFrontend: { search: { concurrent_jobs: 8 } },
      // Some traces (long CI and agent runs especially) get very large;
      // Tempo defaults to 5MB and refuses traces that exceed it with
      // TRACE_TOO_LARGE, so the limit is raised.
      overrides: {
        defaults: {
          global: {
            max_bytes_per_trace: MAX_TRACE_BYTES, // 50MB
          },
          // Per-tenant list of metrics-generator processors to run. Without this
          // the generator pod runs but processes nothing — required for the
          // generator to populate its hash ring with actual work to do.
          metrics_generator: {
            processors: ["service-graphs", "span-metrics", "local-blocks"],
          },
        },
      },
      // Metrics-generator derives Prometheus metrics from spans (service graph,
      // span metrics) and serves TraceQL `rate()` / `quantile_over_time()`
      // queries used by Grafana's Service Graph and Traces panel. Without this
      // block, those queries fail with `error finding generators: empty ring`.
      metricsGenerator: {
        enabled: true,
        remoteWriteUrl:
          "http://prometheus-kube-prometheus-prometheus.prometheus:9090/api/v1/write",
        processor: {
          service_graphs: {},
          span_metrics: {},
          local_blocks: { filter_server_spans: false },
        },
        // Reuse the same PVC mounted at /var/tempo so the generator WAL
        // survives pod restarts.
        storage: {
          path: "/var/tempo/metrics-generator",
          remote_write: [
            {
              url: "http://prometheus-kube-prometheus-prometheus.prometheus:9090/api/v1/write",
              authorization: {
                type: "Bearer",
                credentials_file:
                  "/etc/tempo/secrets/monitoring-api-auth/prometheus-write-token",
              },
            },
          ],
        },
        traces_storage: {
          path: "/var/tempo/metrics-generator-traces",
        },
      },
      // Replace the chart's 1 GiB ballast with a soft Go memory limit that
      // targets 1 GiB of headroom for file cache and other memory.
      memBallastSizeMbs: 0,
      // Expand `${AWS_ACCESS_KEY_ID}` / `${AWS_SECRET_ACCESS_KEY}` from pod
      // env at startup so S3 credentials never appear in the ConfigMap.
      extraArgs: { "config.expand-env": "true" },
      extraEnv: [
        { name: "GOMEMLIMIT", value: "3GiB" },
        {
          name: "AWS_ACCESS_KEY_ID",
          valueFrom: {
            secretKeyRef: {
              name: seaweedfsS3Secret.name,
              key: "SEAWEEDFS_ACCESS_KEY_ID",
            },
          },
        },
        {
          name: "AWS_SECRET_ACCESS_KEY",
          valueFrom: {
            secretKeyRef: {
              name: seaweedfsS3Secret.name,
              key: "SEAWEEDFS_SECRET_ACCESS_KEY",
            },
          },
        },
      ],
      // Reserve the baseline and allow bounded compaction/query bursts. CPU
      // peaked at 0.02 cores over 30 days (5m rate); it has no limit to burst.
      resources: {
        requests: {
          cpu: "250m",
          memory: "1Gi",
        },
        limits: { memory: "4Gi" },
      },
      extraVolumeMounts: [
        {
          name: "monitoring-api-auth",
          mountPath: "/etc/tempo/secrets/monitoring-api-auth",
          readOnly: true,
        },
      ],
    },
    // Persistence configuration (matches the live 256Gi online PVC expansion)
    persistence: {
      enabled: true,
      storageClassName: NVME_STORAGE_CLASS,
      size: Size.gibibytes(256).asString(),
      labels: {
        "velero.io/backup": "disabled",
        "velero.io/exclude-from-backup": "true",
      },
    },
    initContainers: [tempoLocalBlockCleanup],
    // Expose OTLP ports via service
    service: {
      type: "ClusterIP",
    },
    extraVolumes: [
      {
        name: "monitoring-api-auth",
        secret: { secretName: monitoringAuth.name },
      },
    ],
  };

  return helmApplication(chart, {
    name: "tempo",
    namespace: "tempo",
    metadata: {
      annotations: {
        "argocd.argoproj.io/compare-options": "ServerSideDiff=false",
      },
    },
    chart: "tempo",
    // https://github.com/grafana-community/helm-charts/tree/main/charts/tempo
    repoUrl: "https://grafana-community.github.io/helm-charts",
    targetRevision: versions.tempo,
    valuesObject: tempoValues,
    // StatefulSet volume-claim templates are immutable after creation.
    // Kubernetes copies API-defaulted fields (volumeMode, status) into the
    // live template, and the chart's PVC labels never land on that field.
    // Changing Tempo's pod resources (main 16061) re-rendered the
    // Application and the apply-safety preflight refused the sync even
    // though size, storage class, and access modes were unchanged. Ignore
    // the whole field like Loki and Pyroscope. PVC backup labels on created
    // claims are enforced by cluster admission, not this comparison.
    ignoreDifferences: [
      {
        group: "apps",
        kind: "StatefulSet",
        name: "tempo",
        namespace: "tempo",
        jsonPointers: ["/spec/volumeClaimTemplates"],
      },
    ],
    syncPolicy: {
      // selfHeal (velero/seaweedfs precedent): without it, automated sync
      // runs once per revision, so a renderer change under a fixed chart
      // revision strands the app OutOfSync forever. Exactly that happened
      // 2026-08-23: the ArgoCD 10.4.0 bump swapped bundled Helm 3→4, Helm 4
      // drops null-valued default keys during coalesce, and tempo's chart
      // declares `opencensus:` (null) in its default receivers — the desired
      // ConfigMap render changed under 1.24.4 and nothing ever re-converged
      // it, pinning the root app at Progressing.
      automated: { enabled: true, selfHeal: true },
      syncOptions: [
        "CreateNamespace=true",
        "ServerSideApply=true",
        "RespectIgnoreDifferences=true",
      ],
    },
  });
}
