import type { Chart } from "cdk8s";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import { prometheusIngressRule } from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { createServiceMonitor } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/service-monitor.ts";

const NAMESPACE = "minecraft-tsmc";

/**
 * The Storm plugin's Prometheus exporter (`THESTORM_METRICS_BIND`). The itzg
 * chart names both the container port and the embedded ClusterIP Service port
 * after this extraPort entry.
 */
export const TSMC_METRICS_PORT = 9225;
export const TSMC_METRICS_PORT_NAME = "metrics";

/** The labels the itzg chart puts on the `minecraft-tsmc-0` pod. */
const TSMC_POD_SELECTOR = {
  "app.kubernetes.io/instance": "minecraft-tsmc",
  "app.kubernetes.io/name": "minecraft",
};

/**
 * Scrapes The Storm's game-health metrics from `minecraft-tsmc-0`.
 *
 * A ServiceMonitor on the chart's own ClusterIP Service, not a PodMonitor: the
 * metrics port is embedded in that Service beside the Bedrock ports, so targets
 * carry `service="minecraft-tsmc"` like every other first-party scrape. The
 * chart labels that Service, and the `-rcon` Service, `app: minecraft-tsmc`;
 * only the main Service has a `metrics` port, so it is the sole target.
 *
 * `createMinecraftProxyTrust` isolates every pod in the namespace for ingress.
 * NetworkPolicies are additive, so this separate policy admits only the
 * Prometheus server, only to TCP 9225, and only on the game-server pod, without
 * widening the shared proxy-trust helper.
 */
export function createMinecraftTsmcMetrics(chart: Chart): void {
  createServiceMonitor(chart, {
    name: NAMESPACE,
    namespace: NAMESPACE,
    port: TSMC_METRICS_PORT_NAME,
    interval: "30s",
    matchLabels: { app: NAMESPACE },
  });

  new KubeNetworkPolicy(chart, `${NAMESPACE}-metrics`, {
    metadata: { name: `${NAMESPACE}-metrics`, namespace: NAMESPACE },
    spec: {
      podSelector: { matchLabels: TSMC_POD_SELECTOR },
      policyTypes: ["Ingress"],
      ingress: [prometheusIngressRule([TSMC_METRICS_PORT])],
    },
  });
}
