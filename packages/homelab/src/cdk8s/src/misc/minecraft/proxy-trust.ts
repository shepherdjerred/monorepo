import type { Chart } from "cdk8s";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import {
  tcp,
  udp,
  nsPeer,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";

/** PROXY headers are trusted only on TCP ingress from the router namespace. */
export function createMinecraftProxyTrust(
  chart: Chart,
  namespace: string,
  proxyPort: number,
) {
  return new KubeNetworkPolicy(chart, `${namespace}-proxy-trust`, {
    metadata: { name: `${namespace}-proxy-trust`, namespace },
    spec: {
      podSelector: {},
      policyTypes: ["Ingress"],
      ingress: [
        {
          from: [
            {
              ...nsPeer("mc-router"),
              podSelector: {
                matchLabels: { "app.kubernetes.io/name": "mc-router" },
              },
            },
          ],
          ports: [tcp(proxyPort)],
        },
        {
          ports: [8123, 8100, 25_575, 25_580].map((port) => tcp(port)),
        },
        {
          // Bedrock from the internet. NodePort externalTrafficPolicy Local
          // keeps the client address, so this rule has no peer restriction.
          // UDP 19132 is RakNet. TCP 19132 is NetherNet signaling. UDP 19133
          // is NetherNet gameplay.
          ports: [udp(19_132), tcp(19_132), udp(19_133)],
        },
      ],
    },
  });
}
