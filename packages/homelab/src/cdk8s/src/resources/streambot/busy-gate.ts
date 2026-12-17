import { STREAMBOT_METRICS_ENDPOINT } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import type { FirstPartyNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/workload-parts.ts";
import type { FirstPartyWorkerMetrics } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/worker.ts";
import { nsPeer } from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";

/**
 * Internal-only metrics Service + ServiceMonitor so Prometheus scrapes the
 * streambot `/metrics` endpoint on :9466. The separate web Service never
 * exposes this port.
 */
export const STREAMBOT_METRICS_SERVICE: FirstPartyWorkerMetrics = {
  serviceId: "streambot-metrics-service",
  serviceName: STREAMBOT_METRICS_ENDPOINT.service,
  app: "streambot-metrics",
  port: STREAMBOT_METRICS_ENDPOINT.port,
  targetPort: STREAMBOT_METRICS_ENDPOINT.port,
  monitorName: "streambot-metrics",
};

/**
 * Delivery's stream-idle gate reads `GET /busy` on the metrics port before a
 * media release restarts Streambot.
 */
export const STREAMBOT_BUSY_INGRESS_POLICY: FirstPartyNetworkPolicy = {
  name: "streambot-busy-ingress-policy",
  selects: "app",
  ingress: [
    {
      from: [
        {
          ...nsPeer("temporal"),
          podSelector: { matchLabels: { component: "delivery-worker" } },
        },
      ],
      ports: [STREAMBOT_METRICS_ENDPOINT.tcp()],
    },
  ],
};
