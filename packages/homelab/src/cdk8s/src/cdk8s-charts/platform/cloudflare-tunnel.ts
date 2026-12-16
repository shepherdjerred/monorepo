import type { App } from "cdk8s";
import { Chart } from "cdk8s";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import { createCloudflareTunnelCRD } from "@shepherdjerred/homelab/cdk8s/src/resources/cloudflare-tunnel.ts";
import { dnsEgressRule } from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";

export function createCloudflareTunnelChart(app: App) {
  const chart = new Chart(app, "cloudflare-tunnel", {
    namespace: "cloudflare-operator-system",
    disableResourceNameHashes: true,
  });

  // ClusterTunnel is cluster-scoped, but we still need a chart to manage it
  createCloudflareTunnelCRD(chart);

  // The `cloudflare-tunnel` namespace holds no pods (cloudflared runs beside
  // its operator in `cloudflare-operator-system`). Keep the namespace closed
  // by default so nothing unexpectedly scheduled there can reach the cluster.
  new KubeNetworkPolicy(chart, "cloudflare-tunnel-netpol", {
    metadata: {
      name: "cloudflare-tunnel-netpol",
      namespace: "cloudflare-tunnel",
    },
    spec: {
      podSelector: {},
      policyTypes: ["Ingress", "Egress"],
      ingress: [],
      egress: [dnsEgressRule()],
    },
  });
}
