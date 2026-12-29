import { createTrustedTailscaleProxyAddresses } from "@shepherdjerred/flags/ingress-proxy.ts";

export function supportIngressProxyAddresses(directory: string) {
  return createTrustedTailscaleProxyAddresses({
    namespace: "support",
    name: "support-ingress",
    proxyNamespace: "tailscale",
    serviceName: "support",
    port: 7486,
    host: "support",
    directory,
    parentLabels: {
      "tailscale.com/managed": "true",
      "tailscale.com/parent-resource-type": "ingress",
      "tailscale.com/parent-resource-ns": "support",
      "tailscale.com/parent-resource": "support-ingress",
    },
  });
}
