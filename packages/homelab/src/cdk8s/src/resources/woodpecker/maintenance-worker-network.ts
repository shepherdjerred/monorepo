import type { Chart } from "cdk8s";
import { Pods, Service } from "cdk8s-plus-31";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import {
  dnsEgressRule,
  errorsEgress,
  flagsEgress,
  nsPeer,
  prometheusIngressRule,
  publicWebEgressRule,
  seaweedfsEgress,
  tcp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { createServiceMonitor } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/service-monitor.ts";
import { WOODPECKER_CI_NAMESPACE } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/ci/woodpecker-credentials.ts";
import { temporalTelemetryEgressRules } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/telemetry.ts";

export function createMaintenanceWorkerMetricsAndNetworkPolicy(
  chart: Chart,
): void {
  const maintenanceSelector = Pods.select(
    chart,
    "temporal-maintenance-worker-selector",
    { labels: { component: "maintenance-worker" } },
  );
  new Service(chart, "temporal-maintenance-worker-metrics-service", {
    metadata: {
      name: "temporal-maintenance-worker-metrics",
      namespace: WOODPECKER_CI_NAMESPACE,
      labels: { component: "maintenance-worker-metrics" },
    },
    selector: maintenanceSelector,
    ports: [{ name: "metrics", port: 9464 }],
  });
  createServiceMonitor(chart, {
    name: "temporal-maintenance-worker-metrics",
    namespace: WOODPECKER_CI_NAMESPACE,
    matchLabels: { component: "maintenance-worker-metrics" },
  });
  new Service(chart, "temporal-maintenance-worker-app-metrics-service", {
    metadata: {
      name: "temporal-maintenance-worker-app-metrics",
      namespace: WOODPECKER_CI_NAMESPACE,
      labels: { component: "maintenance-worker-app-metrics" },
    },
    selector: maintenanceSelector,
    ports: [{ name: "app-metrics", port: 9465, targetPort: 9465 }],
  });
  createServiceMonitor(chart, {
    name: "temporal-maintenance-worker-app-metrics",
    namespace: WOODPECKER_CI_NAMESPACE,
    port: "app-metrics",
    matchLabels: { component: "maintenance-worker-app-metrics" },
  });

  // Only Prometheus connects, to the two metrics ports.
  //
  // Egress names the cluster peers, then opens the public web broadly. The
  // link-rot scan's lychee checks every http and https link in the
  // repository's Markdown, so its destinations are whatever the docs link to;
  // Kometa, the Trivy DB refresh and the scans' git clones also fetch over
  // HTTPS. lychee.toml already skips private and tailnet hosts, which this
  // rule leaves closed. A link on a port other than 443 or 80 is reported
  // unreachable rather than checked.
  new KubeNetworkPolicy(chart, "temporal-maintenance-worker-netpol", {
    metadata: {
      name: "temporal-maintenance-worker-netpol",
      namespace: WOODPECKER_CI_NAMESPACE,
    },
    spec: {
      podSelector: { matchLabels: { component: "maintenance-worker" } },
      policyTypes: ["Ingress", "Egress"],
      ingress: [prometheusIngressRule([9464, 9465])],
      egress: [
        dnsEgressRule(),
        {
          to: [
            {
              ...nsPeer("temporal"),
              podSelector: { matchLabels: { app: "temporal-server" } },
            },
          ],
          ports: [tcp(7233)],
        },
        flagsEgress(),
        ...temporalTelemetryEgressRules(),
        errorsEgress(),
        // `/v8/clean` on `ci-cache` (TURBO_CACHE_CLEAN_URL).
        { to: [nsPeer("ci-cache")], ports: [tcp(7380)] },
        // Kometa's Plex API (KOMETA_CONFIG).
        { to: [nsPeer("media")], ports: [tcp(32_400)] },
        // SeaweedFS S3 for spilling large Trivy cluster-image scan payloads to ci-handoff.
        seaweedfsEgress(),
        publicWebEgressRule(),
      ],
    },
  });
}
