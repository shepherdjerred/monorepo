import { createHash } from "node:crypto";
import { NVME_STORAGE_CLASS } from "@shepherdjerred/homelab/cdk8s/src/misc/storage/storage-classes.ts";
import type { HelmValuesForChart } from "@shepherdjerred/homelab/cdk8s/src/misc/typed-helm-parameters.ts";
import { CI_AGENT_MAX_WORKFLOWS_LABEL } from "@shepherdjerred/homelab/cdk8s/src/misc/woodpecker.ts";
import { GRAFANA_POSTGRES_SERVER_NAME } from "@shepherdjerred/homelab/cdk8s/src/resources/postgres/grafana-db.ts";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import {
  HOMELAB_CA_BUNDLE,
  HOMELAB_CA_BUNDLE_FILE,
} from "@shepherdjerred/ops-model/kubernetes/homelab-ca.ts";
import { splitImagePin } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/image-pins.ts";

type KubePrometheusStackValues = HelmValuesForChart<"kube-prometheus-stack">;
type GrafanaValues = NonNullable<KubePrometheusStackValues["grafana"]>;
type GrafanaSidecarValues = NonNullable<GrafanaValues["sidecar"]>;
type GrafanaDashboardSidecarValues = Omit<
  NonNullable<GrafanaSidecarValues["dashboards"]>,
  "labelValue"
> & {
  labelValue?: string;
};
type GrafanaValuesWithStringDashboardLabel = Omit<GrafanaValues, "sidecar"> & {
  testFramework?: {
    enabled?: boolean;
  };
  initChownData?: {
    image?: {
      tag?: string;
      sha?: string;
    };
    resources?: {
      requests?: {
        cpu: string;
        memory: string;
      };
    };
  };
  sidecar?: Omit<GrafanaSidecarValues, "dashboards"> & {
    image?: {
      tag?: string;
      sha?: string;
    };
    dashboards?: GrafanaDashboardSidecarValues;
  };
};

type KubeStateMetricsValues = NonNullable<
  KubePrometheusStackValues["kube-state-metrics"]
>;
type KubeStateMetricsWithWoodpeckerMetadata = KubeStateMetricsValues & {
  image?: {
    tag?: string;
    sha?: string;
  };
  metricLabelsAllowlist?: string[];
  metricAnnotationsAllowList?: string[];
  resources?: {
    requests?: Record<string, string | number>;
  };
};

type PrometheusNodeExporterValues = NonNullable<
  KubePrometheusStackValues["prometheus-node-exporter"]
>;
type PrometheusNodeExporterWithDigest = PrometheusNodeExporterValues & {
  image?: {
    tag?: string;
    digest?: string;
  };
};

export type PrometheusValuesWithBlackbox = Omit<
  KubePrometheusStackValues,
  "grafana" | "kube-state-metrics" | "prometheus-node-exporter"
> & {
  grafana?: GrafanaValuesWithStringDashboardLabel;
  "kube-state-metrics"?: KubeStateMetricsWithWoodpeckerMetadata;
  "prometheus-node-exporter"?: PrometheusNodeExporterWithDigest;
};

/**
 * kube-state-metrics only exports pod labels and annotations named here, so
 * this list is what makes CI I/O attribution possible at all.
 *
 * The keys are stamped by the configuration extension
 * (packages/woodpecker-config-extension/src/pipeline/emit.ts) and joined by the
 * recording rules in resources/monitoring/monitoring/rules/woodpecker.ts.
 * Nothing fails loudly if these three drift -- the join just returns an empty
 * vector -- which is why each file names the other two.
 */
const ksmPin = splitImagePin("kube-state-metrics/kube-state-metrics");

export const CI_KUBE_STATE_METRICS_VALUES = {
  image: {
    tag: ksmPin.tag,
    // kube-state-metrics template prepends `@` only, so `sha` MUST carry the `sha256:` prefix.
    sha: ksmPin.digest,
  },
  metricLabelsAllowlist: [
    "pods=[ci.sjer.red/step-key,ci.sjer.red/commit]",
    // ci.sjer.red/workspace-route and -route-state: the RAM workspace route
    // share and CIRamWorkspaceUnavailable count routed claims by both.
    "persistentvolumeclaims=[velero.io/backup,ci.sjer.red/workspace-route,ci.sjer.red/workspace-route-state]",
    // The RAM workspace route's state (resources/woodpecker/workspace-route.ts).
    "configmaps=[ci.sjer.red/ram-workspace-state]",
    // Each agent's slot count, read by WoodpeckerAgentDisconnected.
    `deployments=[${CI_AGENT_MAX_WORKFLOWS_LABEL}]`,
  ],
  metricAnnotationsAllowList: [
    "pods=[ci.sjer.red/branch,ci.sjer.red/pipeline-url]",
  ],
  resources: {
    requests: { cpu: "20m", memory: "128Mi" },
  },
} satisfies KubeStateMetricsWithWoodpeckerMetadata;

export const CI_IO_OBSERVABILITY_VALUES = {
  kubelet: {
    serviceMonitor: {
      cAdvisorInterval: "10s",
    },
  },
  "kube-state-metrics": CI_KUBE_STATE_METRICS_VALUES,
} satisfies Pick<
  PrometheusValuesWithBlackbox,
  "kubelet" | "kube-state-metrics"
>;

type GrafanaDatasourceSidecarValues = NonNullable<
  GrafanaSidecarValues["datasources"]
>;

/**
 * Datasources load once, before Grafana starts, and never through the
 * sidecar's runtime reload.
 *
 * The default watch sidecar races Grafana at pod start: Grafana provisions from
 * a still-empty /etc/grafana/provisioning/datasources and comes up with no
 * datasources, then the sidecar writes datasource.yaml and asks
 * /api/admin/provisioning/datasources/reload to pick it up. That reload
 * authenticates as the chart's `admin` login, which no longer exists (the
 * server admin was renamed), so it gets a 401 and Grafana is left with no
 * datasources until a restart happens to win the race.
 *
 * The chart renders `initDatasources` as an init container in place of the
 * watch sidecar, and `LIST` makes it sync once and exit. With `skipReload`,
 * nothing needs a Grafana credential. Datasource changes take effect through a
 * pod roll driven by {@link GRAFANA_DATASOURCE_HASH_ANNOTATION}.
 */
export const GRAFANA_DATASOURCE_SIDECAR_VALUES = {
  initDatasources: true,
  watchMethod: "LIST",
  skipReload: true,
  alertmanager: {
    handleGrafanaManagedAlerts: true,
  },
} satisfies GrafanaDatasourceSidecarValues;

const GRAFANA_DATASOURCE_PRUNE = true;

export const GRAFANA_ADDITIONAL_DATASOURCES = [
  {
    name: "loki",
    uid: "loki",
    editable: false,
    type: "loki",
    url: "http://loki-gateway.loki",
    version: 1,
  },
  {
    name: "tempo",
    uid: "tempo",
    editable: false,
    type: "tempo",
    url: "http://tempo.tempo.svc:3200",
    version: 1,
    jsonData: {
      tracesToLogsV2: {
        datasourceUid: "loki",
        spanStartTimeShift: "-5m",
        spanEndTimeShift: "5m",
        tags: [{ key: "service.name", value: "service_name" }],
        filterByTraceID: true,
        customQuery: false,
      },
      serviceMap: { datasourceUid: "prometheus" },
      nodeGraph: { enabled: true },
    },
  },
  {
    // Continuous profiling store fed by the Alloy eBPF DaemonSet. Flame
    // graphs are grouped by service_name = <namespace>/<container>.
    name: "pyroscope",
    uid: "pyroscope",
    editable: false,
    // Must be the datasource plugin ID. "grafanapyroscope" is not a
    // registered plugin (health check returns plugin.notRegistered), which
    // left this datasource dead and Profiles Drilldown reporting "Missing
    // Pyroscope data source".
    type: "grafana-pyroscope-datasource",
    url: "http://pyroscope.pyroscope.svc.cluster.local:4040",
    // Bump above the live Grafana DB version when changing provisioned
    // datasource identity fields, or Grafana leaves the stale row in place.
    version: 3,
  },
];

/**
 * Pod-template annotation that rolls Grafana whenever the provisioned
 * datasource config changes. Nothing reloads datasources at runtime (see
 * {@link GRAFANA_DATASOURCE_SIDECAR_VALUES}), so without the roll an edited
 * datasource would update the ConfigMap but never reach Grafana.
 */
export const GRAFANA_DATASOURCE_HASH_ANNOTATION =
  "homelab.sjer.red/grafana-datasource-config-hash";

export function grafanaDatasourceConfigHash(): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        sidecar: GRAFANA_DATASOURCE_SIDECAR_VALUES,
        prune: GRAFANA_DATASOURCE_PRUNE,
        additionalDataSources: GRAFANA_ADDITIONAL_DATASOURCES,
      }),
    )
    .digest("hex")
    .slice(0, 12);
}

const POSTGRES_CA_DIRECTORY = "/etc/grafana/postgres-ca";

export function createGrafanaValues(
  rendererSecretName: string,
): NonNullable<PrometheusValuesWithBlackbox["grafana"]> {
  const initChownPin = splitImagePin("grafana/init-chown-busybox");
  const sidecarPin = splitImagePin("quay.io/kiwigrid/k8s-sidecar");
  return {
    testFramework: { enabled: false },
    "grafana.ini": {
      database: {
        type: "postgres",
        host: `${GRAFANA_POSTGRES_SERVER_NAME}:5432`,
        name: "grafana",
        user: "grafana",
        ssl_mode: "verify-full",
        ca_cert_path: `${POSTGRES_CA_DIRECTORY}/${HOMELAB_CA_BUNDLE_FILE}`,
        password: "$__file{/etc/secrets/postgres/password}",
      },
      feature_toggles: {
        provisioning: true,
        kubernetesDashboards: true,
        grafanaAdvisor: true,
      },
    },
    extraConfigmapMounts: [
      {
        name: "postgres-ca",
        configMap: HOMELAB_CA_BUNDLE,
        mountPath: POSTGRES_CA_DIRECTORY,
        readOnly: true,
        items: [{ key: HOMELAB_CA_BUNDLE_FILE, path: HOMELAB_CA_BUNDLE_FILE }],
      },
    ],
    image: { tag: versions["grafana/grafana"] },
    defaultDashboardsEnabled: true,
    // Baseline request (no limits) so dashboards aren't BestEffort.
    // 30d peak ~55m / ~910Mi.
    resources: {
      requests: {
        cpu: "50m",
        memory: "512Mi",
      },
    },
    imageRenderer: {
      enabled: true,
      // The subchart supplies both GF_RENDERING_RENDERER_TOKEN and AUTH_TOKEN
      // from this Secret's `token` key. One stable owner avoids random tokens
      // changing on every render and conflicting with grafana.ini overrides.
      existingSecret: rendererSecretName,
      image: { tag: versions["grafana/grafana-image-renderer"] },
      // Idle p95 working set is 14Mi (7d, 2026-10-31); renders burst into
      // free node memory.
      resources: {
        requests: { cpu: "50m", memory: "32Mi" },
      },
      serverURL:
        "http://prometheus-grafana-image-renderer.prometheus:8081/render",
      renderingCallbackURL: "http://prometheus-grafana.prometheus:80/",
      env: {
        HTTP_HOST: "0.0.0.0",
        XDG_CONFIG_HOME: "/tmp/.chromium",
        XDG_CACHE_HOME: "/tmp/.chromium",
      },
    },
    extraSecretMounts: [
      {
        name: "postgres-secret-mount",
        secretName:
          "grafana.grafana-postgresql.credentials.postgresql.acid.zalan.do",
        defaultMode: 0o440,
        mountPath: "/etc/secrets/postgres",
        readOnly: true,
      },
    ],
    persistence: {
      enabled: true,
      storageClassName: NVME_STORAGE_CLASS,
      labels: {
        "velero.io/backup": "enabled",
        "velero.io/exclude-from-backup": "false",
      },
    },
    initChownData: {
      image: {
        tag: initChownPin.tag,
        sha: initChownPin.sha,
      },
      resources: {
        requests: { cpu: "10m", memory: "32Mi" },
      },
    },
    useStatefulSet: true,
    podAnnotations: {
      [GRAFANA_DATASOURCE_HASH_ANNOTATION]: grafanaDatasourceConfigHash(),
    },
    sidecar: {
      image: {
        tag: sidecarPin.tag,
        sha: sidecarPin.sha,
      },
      resources: {
        requests: { cpu: "10m", memory: "128Mi" },
      },
      dashboards: {
        label: "homelab_grafana_dashboard",
        labelValue: "1",
        searchNamespace: "ALL",
        provider: {
          allowUiUpdates: false,
        },
      },
      datasources: GRAFANA_DATASOURCE_SIDECAR_VALUES,
    },
    prune: GRAFANA_DATASOURCE_PRUNE,
    additionalDataSources: GRAFANA_ADDITIONAL_DATASOURCES,
  };
}
