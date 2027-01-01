import type { Chart } from "cdk8s";
import {
  IntOrString,
  KubeNetworkPolicy,
  KubeService,
} from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import { ServiceMonitorSpecEndpointsMetricRelabelingsAction } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com.ts";
import { Namespace } from "cdk8s-plus-31";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import type { HelmValuesForChart } from "@shepherdjerred/homelab/cdk8s/src/misc/typed-helm-parameters.ts";
import {
  dnsEgressRule,
  kubernetesApiEgressRule,
  nsPeer,
  prometheusIngressRule,
  tcp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { helmApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";
import { createServiceMonitor } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/service-monitor.ts";
import { chartRevision } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/image-pins.ts";

// NodePort for mc-router to accept all Minecraft connections
const MC_ROUTER_NODE_PORT = 30_000;
const MINECRAFT_PORT = 25_565;
const MC_ROUTER_METRICS_PORT = 8080;

export function createMcRouterNamespace(chart: Chart): void {
  new Namespace(chart, "mc-router-namespace", {
    metadata: {
      name: "mc-router",
    },
  });
}

/**
 * mc-router accepts public Minecraft traffic on NodePort 30000 -> 25565
 * (`externalTrafficPolicy: Local` preserves client IPs), watches Services and
 * auto-scales StatefulSets via the Kubernetes API, and proxies players to
 * `minecraft-tsmc:25565`.
 */
export function createMcRouterNetworkPolicy(chart: Chart): void {
  new KubeNetworkPolicy(chart, "mc-router-netpol", {
    metadata: {
      name: "mc-router-netpol",
      namespace: "mc-router",
    },
    spec: {
      podSelector: {
        matchLabels: {
          "app.kubernetes.io/name": "mc-router",
          "app.kubernetes.io/instance": "mc-router",
        },
      },
      policyTypes: ["Ingress", "Egress"],
      ingress: [
        {
          from: [{ ipBlock: { cidr: "0.0.0.0/0" } }],
          ports: [tcp(MINECRAFT_PORT)],
        },
        prometheusIngressRule([MC_ROUTER_METRICS_PORT]),
      ],
      egress: [
        dnsEgressRule(),
        kubernetesApiEgressRule(),
        {
          to: [nsPeer("minecraft-tsmc")],
          ports: [tcp(MINECRAFT_PORT)],
        },
      ],
    },
  });
}

export function createMcRouterMetrics(chart: Chart): void {
  new KubeService(chart, "mc-router-metrics-service", {
    metadata: {
      name: "mc-router-metrics",
      namespace: "mc-router",
      labels: { app: "mc-router-metrics" },
      annotations: {
        "ignore-check.kube-linter.io/dangling-service":
          "Selects pods deployed by the mc-router ArgoCD Helm Application.",
      },
    },
    spec: {
      selector: {
        "app.kubernetes.io/name": "mc-router",
        "app.kubernetes.io/instance": "mc-router",
      },
      ports: [
        {
          name: "metrics",
          port: MC_ROUTER_METRICS_PORT,
          targetPort: IntOrString.fromNumber(MC_ROUTER_METRICS_PORT),
          protocol: "TCP",
        },
      ],
    },
  });
  createServiceMonitor(chart, {
    name: "mc-router",
    namespace: "mc-router",
    port: "metrics",
    path: "/metrics",
    matchLabels: { app: "mc-router-metrics" },
    metricRelabelings: [
      {
        sourceLabels: ["__name__"],
        regex: "mc_router_.*",
        action: ServiceMonitorSpecEndpointsMetricRelabelingsAction.KEEP,
      },
    ],
  });
}

export function createMcRouterApp(chart: Chart) {
  createMcRouterNamespace(chart);
  createMcRouterNetworkPolicy(chart);
  createMcRouterMetrics(chart);

  const mcRouterValues: HelmValuesForChart<"mc-router"> = {
    image: { tag: versions["itzg/mc-router"], pullPolicy: "IfNotPresent" },
    services: {
      extraServiceSpec: { externalTrafficPolicy: "Local" },
      minecraft: {
        type: "NodePort",
        port: 25_565,
        nodePort: MC_ROUTER_NODE_PORT,
      },
    },
    minecraftRouter: {
      useProxyProtocol: true,
      // Enable auto-scale up: wake servers when players connect
      autoScale: {
        up: {
          enabled: true,
        },
        // Enable auto-scale down: hibernate servers after idle period
        down: {
          enabled: true,
          after: "10m",
        },
      },
      // Enable prometheus metrics for monitoring
      metrics: {
        backend: "prometheus",
      },
      // Increase connection rate limit for multiple players joining simultaneously
      connectionRateLimit: 10,
    },
    resources: {
      requests: {
        memory: "64Mi",
        cpu: "50m",
      },
      limits: {
        memory: "128Mi",
      },
    },
  };

  // OpenTofu owns the game aliases and SRV records. Temporal updates the
  // address records behind the aliases.

  return helmApplication(chart, {
    name: "mc-router",
    namespace: "mc-router",
    chart: "mc-router",
    repoUrl: "ghcr.io/itzg/minecraft-server-charts",
    targetRevision: chartRevision("mc-router"),
    valuesObject: mcRouterValues,
    syncPolicy: {
      automated: { enabled: true, selfHeal: true },
      syncOptions: ["CreateNamespace=true"],
    },
  });
}
