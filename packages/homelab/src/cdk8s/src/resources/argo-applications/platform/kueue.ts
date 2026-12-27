import type { Chart } from "cdk8s";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import {
  ServiceMonitor,
  ServiceMonitorSpecEndpointsScheme,
} from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com.ts";
import { Namespace } from "cdk8s-plus-31";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import type { HelmValuesForChart } from "@shepherdjerred/homelab/cdk8s/src/misc/typed-helm-parameters.ts";
import {
  controlPlaneIngressRule,
  dnsEgressRule,
  kubernetesApiEgressRule,
  prometheusIngressRule,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { helmApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";
import { catalogPin } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/image-pins.ts";

// The Kueue Helm chart uses a single YAML string for the entire controller config.
// Individual top-level values don't work — must override the full controllerManagerConfigYaml.
//
// `pod` is what admits Woodpecker CI: its Kubernetes backend creates bare pods,
// not Jobs. Pod integration has no label selector (v1beta2 removed
// podOptions), so it covers every pod in a namespace carrying the managed
// label -- only `woodpecker-ci`, which holds nothing that must start while
// Kueue is down. With it enabled the pod webhook is fail-closed: while Kueue
// is unavailable, CI pods fail to create rather than run unadmitted.
const KUEUE_CONFIG_YAML = `
apiVersion: config.kueue.x-k8s.io/v1beta2
kind: Configuration
manageJobsWithoutQueueName: true
managedJobsNamespaceSelector:
  matchLabels:
    kueue.x-k8s.io/managed-namespace: "true"
# Kueue's PodsReady timeout (30m) evicts and requeues a workload whose pods
# are not Ready in time. Woodpecker step pods can legitimately sit unready
# behind slow image pulls on the CI node, and a requeue only discards that
# progress. Keep quota admission; disable only the readiness eviction.
featureGates:
  DisableWaitForPodsReady: true
health:
  healthProbeBindAddress: :8081
metrics:
  bindAddress: :8443
webhook:
  port: 9443
leaderElection:
  leaderElect: true
  resourceName: c1f6bfd2.kueue.x-k8s.io
  # Defaults (15s lease / 10s renew) lost leadership ~every 10-15 min under
  # CI load on the shared single node (19 restarts on 2026-07-18 alone —
  # each one a webhook outage that wedged or phantomed CI jobs). Generous
  # deadlines are safe on a single-replica install: there is no competing
  # candidate, so slow renewal beats process suicide.
  leaseDuration: 60s
  renewDeadline: 40s
  retryPeriod: 5s
controller:
  groupKindConcurrency:
    Job.batch: 5
    Pod: 5
    Workload.kueue.x-k8s.io: 5
    LocalQueue.kueue.x-k8s.io: 1
    ClusterQueue.kueue.x-k8s.io: 1
    ResourceFlavor.kueue.x-k8s.io: 1
clientConnection:
  qps: 50
  burst: 100
integrations:
  frameworks:
    - batch/job
    - pod
# Delivery jobs delete their Jobs without cascading ownerReferences on finished
# Workloads, leaving thousands of ~33 KB Workload objects in etcd indefinitely.
# Expire finished and deactivated Workloads after 24h.
objectRetentionPolicies:
  workloads:
    afterFinished: 24h
    afterDeactivatedByKueue: 24h
`.trim();

export function createKueueNamespace(chart: Chart): void {
  new Namespace(chart, "kueue-namespace", {
    metadata: {
      name: "kueue-system",
    },
  });
}

// The Kueue chart's ServiceMonitor carries the chart's own labels, while
// this cluster deliberately selects monitors with `release: prometheus`.
// Keep a selected monitor here so kueue_pending_workloads is actually
// scraped without broadening Prometheus to every ServiceMonitor in the
// cluster.
export function createKueueMetricsServiceMonitor(chart: Chart): void {
  new ServiceMonitor(chart, "kueue-metrics-service-monitor", {
    metadata: {
      name: "kueue-controller-manager-metrics",
      namespace: "kueue-system",
      labels: { release: "prometheus" },
      annotations: { "argocd.argoproj.io/sync-wave": "2" },
    },
    spec: {
      selector: {
        matchLabels: {
          "control-plane": "controller-manager",
          "app.kubernetes.io/instance": "kueue",
          "app.kubernetes.io/name": "kueue",
        },
      },
      endpoints: [
        {
          port: "https",
          path: "/metrics",
          scheme: ServiceMonitorSpecEndpointsScheme.HTTPS,
          bearerTokenFile:
            "/var/run/secrets/kubernetes.io/serviceaccount/token",
          tlsConfig: { insecureSkipVerify: true },
        },
      ],
    },
  });
}

/**
 * Kueue controller-manager serves validating/mutating admission webhooks on
 * 9443 and the visibility aggregated APIService on 8082 to kube-apiserver,
 * exposes metrics on 8443 and visibility-server metrics on 8082 to Prometheus
 * (both services match `kueue-controller-manager-metrics`), and reconciles via
 * the Kubernetes API.
 */
export function createKueueNetworkPolicy(chart: Chart): void {
  new KubeNetworkPolicy(chart, "kueue-system-netpol", {
    metadata: {
      name: "kueue-system-netpol",
      namespace: "kueue-system",
    },
    spec: {
      podSelector: {},
      policyTypes: ["Ingress", "Egress"],
      ingress: [
        controlPlaneIngressRule([9443, 8082]),
        prometheusIngressRule([8443, 8082]),
      ],
      egress: [dnsEgressRule(), kubernetesApiEgressRule()],
    },
  });
}

export function createKueueApp(chart: Chart) {
  createKueueNamespace(chart);
  createKueueNetworkPolicy(chart);

  const kueueValues: HelmValuesForChart<"kueue"> = {
    // Only renders an unselected ServiceMonitor and a Role for a
    // `prometheus-k8s` account this cluster does not have; the monitor below
    // does the scraping with Prometheus' cluster-wide read access.
    enablePrometheus: false,
    controllerManager: {
      manager: {
        image: {
          tag: catalogPin("kueue/kueue"),
        },
        priorityClassName: "infrastructure-critical",
        // Back to the chart-default requests: the 100m/256Mi downsizing was
        // measured against pre-replatform load, and a 100m CPU weight gets
        // starved during the static pipeline's build bursts — missed lease
        // renewals crash-looped kueue (2026-07-18). Requests are the cgroup
        // weight under contention; this is a correctness knob here, not a
        // capacity one.
        // Memory request: measured p95 working set (195Mi over 7d,
        // 2026-10-31) plus a margin.
        resources: {
          requests: {
            cpu: "500m",
            memory: "256Mi",
          },
          limits: {
            cpu: "2000m",
            memory: "1Gi",
          },
        },
      },
    },
    managerConfig: {
      controllerManagerConfigYaml: KUEUE_CONFIG_YAML,
    },
  };

  createKueueMetricsServiceMonitor(chart);

  return helmApplication(chart, {
    name: "kueue",
    namespace: "kueue-system",
    chart: "kueue",
    repoUrl: "registry.k8s.io/kueue/charts",
    targetRevision: versions.kueue.split("@")[0] ?? versions.kueue,
    valuesObject: kueueValues,
    syncPolicy: {
      automated: { enabled: true },
      syncOptions: ["CreateNamespace=true", "ServerSideApply=true"],
    },
  });
}
