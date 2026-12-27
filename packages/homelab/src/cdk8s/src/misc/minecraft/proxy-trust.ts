import type { Chart } from "cdk8s";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import {
  blackboxExporterPeer,
  cloudflareTunnelPeer,
  nsPeer,
  tcp,
  udp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { MINECRAFT_LIVEMAP_PORT } from "./minecraft-ports.ts";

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
        // BlueMap livemap is exposed only via Tailscale Ingress, Cloudflare
        // Tunnel, and blackbox-exporter probes. RCON (25575) and MCBridge
        // (25580) are reached strictly over loopback via `kubectl exec` and
        // `kubectl port-forward`, so neither needs pod-network ingress.
        {
          from: [
            nsPeer("tailscale"),
            cloudflareTunnelPeer(),
            blackboxExporterPeer(),
          ],
          ports: [tcp(MINECRAFT_LIVEMAP_PORT)],
        },
        {
          // Bedrock from the internet. NodePort externalTrafficPolicy Local
          // keeps the client address, so this rule has no peer restriction.
          // UDP 19132 is RakNet. TCP 19132 is NetherNet signaling. UDP 19133
          // is NetherNet gameplay.
          ports: [udp(19_132), tcp(19_132), udp(19_133)],
        },
        {
          // Simple Voice Chat from the internet. NodePort externalTrafficPolicy
          // Local keeps the client address, so this rule has no peer restriction.
          // UDP 24454 is proximity and group voice.
          ports: [udp(24_454)],
        },
      ],
    },
  });
}
