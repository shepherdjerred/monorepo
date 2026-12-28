import type { Chart } from "cdk8s";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import { Namespace } from "cdk8s-plus-31";
import type { HelmValuesForChart } from "@shepherdjerred/homelab/cdk8s/src/misc/typed-helm-parameters.ts";
import {
  dnsEgressRule,
  kubernetesApiEgressRule,
  prometheusIngressRule,
  pyroscopePeer,
  tcp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { helmApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";
import {
  catalogPin,
  chartRevision,
} from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/image-pins.ts";

// Grafana Alloy River config: eBPF-sample every pod on the local node kernel-side
// and push profiles to Pyroscope. No application instrumentation — works for the
// Bun + WASM discord-plays bots (and everything else). `service_name` (the label
// Pyroscope groups by) is set to <namespace>/<container>.
const ALLOY_EBPF_CONFIG = `
discovery.kubernetes "local_pods" {
  role = "pod"
  selectors {
    role  = "pod"
    field = "spec.nodeName=" + coalesce(sys.env("NODE_NAME"), "")
  }
}

discovery.relabel "ebpf" {
  targets = discovery.kubernetes.local_pods.targets

  rule {
    source_labels = ["__meta_kubernetes_namespace"]
    target_label  = "namespace"
  }
  rule {
    source_labels = ["__meta_kubernetes_pod_name"]
    target_label  = "pod"
  }
  rule {
    source_labels = ["__meta_kubernetes_pod_container_name"]
    target_label  = "container"
  }
  rule {
    source_labels = ["__meta_kubernetes_pod_node_name"]
    target_label  = "node"
  }
  rule {
    source_labels = ["__meta_kubernetes_namespace", "__meta_kubernetes_pod_container_name"]
    separator     = "/"
    target_label  = "service_name"
  }
}

pyroscope.ebpf "default" {
  forward_to = [pyroscope.write.default.receiver]
  targets    = discovery.relabel.ebpf.output
}

pyroscope.write "default" {
  endpoint {
    url = "http://pyroscope.pyroscope.svc.cluster.local:4040"
  }
}
`;

/**
 * Grafana Alloy as a privileged eBPF profiling DaemonSet feeding Pyroscope.
 *
 * SECURITY: this is a cluster-wide privileged DaemonSet (hostPID + privileged
 * securityContext + CAP_SYS_ADMIN/BPF/PERFMON) — required for kernel-side eBPF
 * profiling of every pod on the node with no app changes. This privileged
 * boundary is the accepted trade-off for the profiling capability.
 * It only pushes profiles to the in-cluster Pyroscope; it has no ingress.
 */
// The DaemonSet is privileged (hostPID + privileged container), so the namespace
// must opt out of the cluster-default "baseline" Pod Security enforcement.
// CreateNamespace=true creates a bare namespace without these labels, which
// blocks every pod the daemonset-controller tries to create.
export function createAlloyNamespace(chart: Chart): void {
  new Namespace(chart, "alloy-namespace", {
    metadata: {
      name: "alloy",
      labels: {
        "pod-security.kubernetes.io/enforce": "privileged",
        "pod-security.kubernetes.io/audit": "privileged",
        "pod-security.kubernetes.io/warn": "privileged",
      },
    },
  });
}

/**
 * Alloy eBPF profiler discovers local pods via the Kubernetes API, pushes
 * profiles to Pyroscope on 4040, and exposes metrics to Prometheus on 12345.
 */
export function createAlloyNetworkPolicy(chart: Chart): void {
  new KubeNetworkPolicy(chart, "alloy-netpol", {
    metadata: {
      name: "alloy-netpol",
      namespace: "alloy",
    },
    spec: {
      podSelector: {},
      policyTypes: ["Ingress", "Egress"],
      ingress: [prometheusIngressRule([12_345])],
      egress: [
        dnsEgressRule(),
        kubernetesApiEgressRule(),
        { to: [pyroscopePeer()], ports: [tcp(4040)] },
      ],
    },
  });
}

export function createAlloyApp(chart: Chart) {
  createAlloyNamespace(chart);
  createAlloyNetworkPolicy(chart);

  const alloyValues: HelmValuesForChart<"alloy"> = {
    image: {
      tag: catalogPin("grafana/alloy"),
    },
    controller: {
      type: "daemonset",
      // eBPF reads host PIDs from /proc; share the host PID namespace.
      hostPID: true,
      // No CI-node toleration: profiling stays on production. On liskov the
      // hostPID profiler mapped executables from short-lived CI workspace
      // volumes and kept their ZFS datasets busy after the pods exited.
      updateStrategy: {
        type: "RollingUpdate",
        rollingUpdate: { maxUnavailable: 1 },
      },
    },
    alloy: {
      // pyroscope.ebpf is a public-preview component; allow non-stable components.
      stabilityLevel: "experimental",
      // eBPF requires elevated privileges to load BPF programs and read /proc.
      securityContext: {
        privileged: true,
        runAsUser: 0,
        runAsGroup: 0,
        readOnlyRootFilesystem: false,
      },
      // Node name for the local-node pod field selector in the River config.
      extraEnv: [
        // Supported by the embedded OTel profiler. Doubles the executable and
        // stack-delta maps; the default 65,536 entries exhaust on pod churn.
        { name: "OTEL_PROFILING_AGENT_MAP_SCALE_FACTOR", value: "1" },
        {
          name: "NODE_NAME",
          valueFrom: {
            fieldRef: {
              fieldPath: "spec.nodeName",
            },
          },
        },
      ],
      configMap: {
        content: ALLOY_EBPF_CONFIG,
      },
      // Chart default is 10m/50Mi; eBPF profiling actually runs at ~200m/900Mi
      // peak, so request honest steady-state values (7d p95 working set 600Mi,
      // 2026-10-31). No limits — profiling load scales with pod churn and a
      // kill here loses profiles.
      resources: {
        requests: {
          cpu: "100m",
          memory: "768Mi",
        },
      },
    },
    serviceMonitor: {
      enabled: true,
      interval: "30s",
      additionalLabels: { release: "prometheus" },
    },
  };

  return helmApplication(chart, {
    name: "alloy",
    namespace: "alloy",
    chart: "alloy",
    // https://github.com/grafana/alloy/tree/main/operations/helm/charts/alloy
    repoUrl: "ghcr.io/grafana/helm-charts",
    targetRevision: chartRevision("alloy"),
    valuesObject: alloyValues,
    syncPolicy: {
      automated: { enabled: true, selfHeal: true },
      syncOptions: ["CreateNamespace=true", "ServerSideApply=true"],
    },
  });
}
