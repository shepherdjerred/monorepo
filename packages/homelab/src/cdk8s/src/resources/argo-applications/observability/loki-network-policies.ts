import type { Chart } from "cdk8s";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import {
  alertmanagerPeer,
  blackboxProbeIngressRule,
  dnsEgressRule,
  intraNamespaceRule,
  kubernetesApiEgressRule,
  nsPeer,
  prometheusIngressRule,
  tailscaleIngressRule,
  tcp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { ALERTMANAGER_GATEWAY_PORT } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/observability/monitoring-auth-gateways.ts";

/**
 * Companion NetworkPolicies for Loki's four workload classes (`gateway`,
 * `single-binary`, `canary`, and the memcached chunks/results caches).
 */
export function createLokiNetworkPolicies(chart: Chart): void {
  // Gateway: receives OTLP/Loki HTTP pushes and Grafana queries on 8080,
  // forwarding to Loki single-binary.
  new KubeNetworkPolicy(chart, "loki-gateway-netpol", {
    metadata: { name: "loki-gateway-netpol", namespace: "loki" },
    spec: {
      podSelector: {
        matchLabels: {
          "app.kubernetes.io/name": "loki",
          "app.kubernetes.io/component": "gateway",
        },
      },
      policyTypes: ["Ingress", "Egress"],
      ingress: [
        intraNamespaceRule(),
        { from: [{ namespaceSelector: {} }], ports: [tcp(8080)] },
      ],
      egress: [dnsEgressRule(), { to: [{ podSelector: {} }] }],
    },
  });

  // Single-binary: serves gateway, canary, Tailscale UI, Prometheus scrapes,
  // and infra-worker queries; pushes ruler alerts to Alertmanager and watches
  // ConfigMap alert rules via the Kubernetes API.
  new KubeNetworkPolicy(chart, "loki-single-binary-netpol", {
    metadata: { name: "loki-single-binary-netpol", namespace: "loki" },
    spec: {
      podSelector: {
        matchLabels: {
          "app.kubernetes.io/name": "loki",
          "app.kubernetes.io/component": "single-binary",
        },
      },
      policyTypes: ["Ingress", "Egress"],
      ingress: [
        intraNamespaceRule(),
        tailscaleIngressRule([3100]),
        blackboxProbeIngressRule(3100),
        prometheusIngressRule([3100]),
        {
          from: [
            {
              ...nsPeer("temporal"),
              podSelector: { matchLabels: { component: "infra-worker" } },
            },
          ],
          ports: [tcp(3100)],
        },
      ],
      egress: [
        dnsEgressRule(),
        { to: [{ podSelector: {} }] },
        kubernetesApiEgressRule(),
        {
          to: [alertmanagerPeer()],
          ports: [tcp(ALERTMANAGER_GATEWAY_PORT)],
        },
      ],
    },
  });

  // Canary DaemonSet: writes/queries Loki intra-namespace; scraped on 3500.
  new KubeNetworkPolicy(chart, "loki-canary-netpol", {
    metadata: { name: "loki-canary-netpol", namespace: "loki" },
    spec: {
      podSelector: {
        matchLabels: {
          "app.kubernetes.io/name": "loki",
          "app.kubernetes.io/component": "canary",
        },
      },
      policyTypes: ["Ingress", "Egress"],
      ingress: [prometheusIngressRule([3500])],
      egress: [dnsEgressRule(), { to: [{ podSelector: {} }] }],
    },
  });

  // Chunks and results memcached caches: served intra-namespace on 11211,
  // metrics scraped by Prometheus on 9150.
  new KubeNetworkPolicy(chart, "loki-cache-netpol", {
    metadata: { name: "loki-cache-netpol", namespace: "loki" },
    spec: {
      podSelector: {
        matchLabels: { "app.kubernetes.io/name": "loki" },
        matchExpressions: [
          {
            key: "app.kubernetes.io/component",
            operator: "In",
            values: ["memcached-chunks-cache", "memcached-results-cache"],
          },
        ],
      },
      policyTypes: ["Ingress", "Egress"],
      ingress: [intraNamespaceRule(), prometheusIngressRule([9150])],
      egress: [dnsEgressRule()],
    },
  });
}
