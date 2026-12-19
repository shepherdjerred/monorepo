import type { Chart } from "cdk8s";
import {
  ARGOCD_ORIGIN_CA_FILENAME,
  createCloudflareTunnelBinding,
} from "@shepherdjerred/homelab/cdk8s/src/misc/cloudflare-tunnel.ts";

/**
 * ArgoCD's public tunnel. A TunnelBinding is cloudflare-operator's custom
 * resource and ArgoCD precedes every other Application environment, so from
 * the cutover the cloudflare-operator environment deploys it after the
 * operator; the root keeps rendering it right after ArgoCD's other objects.
 */
export function createArgoCdTunnel(chart: Chart): void {
  // argocd-server defaults to HTTPS-only on its single pod port (8080 with TLS
  // auto-detection). The Service exposes port 80 → 8080 which returns 307
  // redirect-to-HTTPS for plain HTTP — and cloudflared's default origin is
  // http://, producing an infinite 307 loop and breaking the CI ArgoCD health
  // check. Target HTTPS explicitly.
  //
  // Apply this after the CA file is mounted in every connector and the
  // origin is serving its issued certificate.
  createCloudflareTunnelBinding(chart, "argocd-cf-tunnel", {
    serviceName: "argocd-server",
    namespace: "argocd",
    protocol: "https",
    caPool: ARGOCD_ORIGIN_CA_FILENAME,
    port: 443,
    // The Ingress registers the same backend probe.
    probeModule: "https_2xx_insecure",
  });
}
