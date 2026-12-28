import type { Chart } from "cdk8s";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import { CLOUDFLARE_TUNNEL_SECRET_NAME } from "@shepherdjerred/homelab/cdk8s/src/misc/cloudflare-tunnel.ts";
import {
  controlPlaneIngressRule,
  dnsEgressRule,
  externalHttpsEgressRule,
  homeAssistantEgressRule,
  kubernetesApiEgressRule,
  prometheusIngressRule,
  publicAddressPeer,
  tcp,
  udp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import { argoApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";
import { sourceCommitSha } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/image-pins.ts";

// 1Password item ID for Cloudflare API token
const CLOUDFLARE_TUNNEL_1PASSWORD_ITEM_ID = "sc5kj6xthlxmdn7k4mesdr2mju";

/**
 * Per-component NetworkPolicies for the two workloads in
 * `cloudflare-operator-system`:
 * - `cloudflare-operator-controller-manager`: serves CRD conversion webhooks
 *   on 9443 to kube-apiserver and metrics on 8443 to Prometheus; reconciles
 *   against the Kubernetes API and Cloudflare API (public HTTPS 443).
 * - `homelab-tunnel` (`cloudflared`): scraped by Prometheus on 2000; dials
 *   Cloudflare Edge over QUIC (UDP 7844), HTTP/2 (TCP 7844), and HTTPS (443)
 *   and forwards TunnelBinding traffic to in-cluster pod Services (each target
 *   namespace enforces its own Ingress policy) plus host-network Home
 *   Assistant (`home-homeassistant-service:8123`).
 */
export function createCloudflareOperatorNetworkPolicies(chart: Chart): void {
  new KubeNetworkPolicy(
    chart,
    "cloudflare-operator-controller-manager-netpol",
    {
      metadata: {
        name: "cloudflare-operator-controller-manager-netpol",
        namespace: "cloudflare-operator-system",
      },
      spec: {
        podSelector: {
          matchLabels: { "control-plane": "controller-manager" },
        },
        policyTypes: ["Ingress", "Egress"],
        ingress: [
          controlPlaneIngressRule([9443]),
          prometheusIngressRule([8443]),
        ],
        egress: [
          dnsEgressRule(),
          kubernetesApiEgressRule(),
          externalHttpsEgressRule(),
        ],
      },
    },
  );

  new KubeNetworkPolicy(chart, "cloudflared-netpol", {
    metadata: {
      name: "cloudflared-netpol",
      namespace: "cloudflare-operator-system",
    },
    spec: {
      podSelector: {
        matchLabels: { "cfargotunnel.com/app": "cloudflared" },
      },
      policyTypes: ["Ingress", "Egress"],
      ingress: [prometheusIngressRule([2000])],
      egress: [
        dnsEgressRule(),
        // Cloudflare Edge tunnel transport: QUIC (UDP 7844), HTTP/2 fallback
        // (TCP 7844), and HTTPS (TCP 443) to public internet addresses only.
        {
          to: [publicAddressPeer()],
          ports: [udp(7844), tcp(7844), tcp(443)],
        },
        // Proxied TunnelBinding traffic to pod-network backend Services across
        // namespaces; each target workload enforces its own Ingress policy.
        { to: [{ namespaceSelector: {} }] },
        // `homeassistant.sjer.red` forwards to `home-homeassistant-service`,
        // whose `hostNetwork: true` pod advertises the production node IP.
        homeAssistantEgressRule(),
      ],
    },
  });
}

/** Objects the root renders beside the Application; the `cloudflare-operator-companion` companion chart renders the same objects under transition rendering. */
export function createCloudflareOperatorResources(chart: Chart): void {
  // Note: The cloudflare-operator-system namespace is created by the operator's
  // own Kustomize manifests. We don't create it here to avoid duplicate ownership.

  // Create the 1Password-synced secret in cloudflare-operator-system namespace
  // This is required for ClusterTunnel to authenticate with Cloudflare API
  onePasswordSecret(
    chart,
    "cloudflare-tunnel-config-operator-system",
    CLOUDFLARE_TUNNEL_1PASSWORD_ITEM_ID,
    {
      name: CLOUDFLARE_TUNNEL_SECRET_NAME,
      namespace: "cloudflare-operator-system",
    },
  );

  createCloudflareOperatorNetworkPolicies(chart);
}

export function createCloudflareOperatorApp(chart: Chart) {
  createCloudflareOperatorResources(chart);

  return argoApplication(chart, {
    name: "cloudflare-operator",
    namespace: "cloudflare-operator-system",
    source: {
      // https://github.com/adyanth/cloudflare-operator
      repoUrl: "https://github.com/adyanth/cloudflare-operator.git",
      targetRevision: sourceCommitSha("adyanth/cloudflare-operator"),
      path: "config/default",
      // Upstream's config/manager names its image `controller` and, since
      // v0.14.0, no longer pins it at the tag; Delivery binds this override
      // to the acquired image of the same release.
      kustomize: {
        images: [
          `controller=docker.io/adyanth/cloudflare-operator:${versions["docker.io/adyanth/cloudflare-operator"]}`,
        ],
      },
    },
    syncPolicy: {
      automated: { enabled: true },
    },
  });
}
