import { ApiObject, type Chart } from "cdk8s";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import type { HelmValuesForChart } from "@shepherdjerred/homelab/cdk8s/src/misc/typed-helm-parameters.ts";
import type { TailscaleProxyClass } from "@shepherdjerred/homelab/cdk8s/src/misc/tailscale.ts";
import {
  clusterNodeBridgePeers,
  dnsEgressRule,
  homeAssistantEgressRule,
  homeLanPeer,
  kubernetesApiEgressRule,
  publicAddressPeer,
  scryptedEgressRule,
  tailnetPeer,
  tcp,
  udp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import { helmApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";
import { splitImagePin } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/image-pins.ts";

// Memory requests follow each class's measured p95 proxy working set (7d,
// 2026-10-31): standard 25-48Mi (most ~28Mi), medium 25-51Mi, heavy 70-123Mi.
// Bursts above the request use free node memory; proxies have no limit.
const PROXY_REQUESTS: Record<
  TailscaleProxyClass,
  { cpu: string; memory: string }
> = {
  standard: { cpu: "20m", memory: "32Mi" },
  medium: { cpu: "20m", memory: "64Mi" },
  heavy: { cpu: "50m", memory: "128Mi" },
};

export function createTailscaleProxyClasses(chart: Chart): void {
  for (const [name, requests] of Object.entries(PROXY_REQUESTS)) {
    new ApiObject(chart, `tailscale-proxy-class-${name}`, {
      apiVersion: "tailscale.com/v1alpha1",
      kind: "ProxyClass",
      metadata: {
        name,
        annotations: { "argocd.argoproj.io/sync-wave": "2" },
      },
      spec: {
        statefulSet: {
          pod: {
            tailscaleContainer: { resources: { requests } },
            tailscaleInitContainer: {
              resources: { requests: { cpu: "5m", memory: "16Mi" } },
            },
          },
        },
      },
    });
  }
}

/**
 * Tailscale control plane, OAuth API, DERP relays, ACME TLS issuance, and STUN
 * probes to public internet addresses only (excluding RFC 1918 and Tailscale
 * CGNAT). Includes TCP 80 for Tailscale's `ts2021` Noise control-plane upgrade
 * and DERP captive-portal checks, TCP 443 for HTTPS/DERP/OAuth/ACME, and UDP
 * 3478 for DERP STUN probes.
 */
function tailscaleControlPlaneEgressRule() {
  return {
    to: [publicAddressPeer()],
    ports: [tcp(443), tcp(80), udp(3478)],
  };
}

/**
 * Per-component NetworkPolicies for the two workload groups in `tailscale`:
 * - `operator` (`app: operator`): default-deny ingress (`APISERVER_PROXY=false`,
 *   no Services or Prometheus monitors target it); egress to cluster DNS,
 *   Kubernetes API (6443), and Tailscale OAuth / control plane / DERP / STUN.
 * - Managed Tailscale proxy pods (`tailscale.com/managed: "true"`, covering
 *   both Tailscale Ingress proxies and L4 Service proxies like
 *   `woodpecker-grpc`):
 *   - Ingress: direct WireGuard / DISCO UDP (`1024-65535`, including default
 *     `41641` and ephemeral `--port=0` sockets) from tailnet peers; all TCP
 *     ingress and privileged UDP ports remain denied.
 *   - Egress: cluster DNS, Kubernetes API (6443, for Secret-backed Tailscale
 *     node state and ACME certs), Tailscale control plane / DERP / STUN / ACME,
 *     direct WireGuard / DISCO UDP (`1024-65535`) to public peers, home LAN,
 *     tailnet CGNAT, and cluster node Flannel bridge/VTEP addresses, in-cluster
 *     backend forwarding (`namespaceSelector: {}`, where each target namespace
 *     enforces its own `tailscaleIngressRule`), plus host-network Home
 *     Assistant (`8123`) and Scrypted (`11080`).
 */
export function createTailscaleNetworkPolicies(chart: Chart): void {
  new KubeNetworkPolicy(chart, "tailscale-operator-netpol", {
    metadata: {
      name: "tailscale-operator-netpol",
      namespace: "tailscale",
    },
    spec: {
      podSelector: {
        matchLabels: { app: "operator" },
      },
      policyTypes: ["Ingress", "Egress"],
      ingress: [],
      egress: [
        dnsEgressRule(),
        kubernetesApiEgressRule(),
        tailscaleControlPlaneEgressRule(),
      ],
    },
  });

  new KubeNetworkPolicy(chart, "tailscale-proxy-netpol", {
    metadata: {
      name: "tailscale-proxy-netpol",
      namespace: "tailscale",
    },
    spec: {
      podSelector: {
        matchLabels: { "tailscale.com/managed": "true" },
      },
      policyTypes: ["Ingress", "Egress"],
      ingress: [
        {
          // Direct WireGuard / DISCO UDP NAT traversal to each proxy pod's
          // ephemeral magicsock socket (`--port=0`, plus default 41641).
          // `tailscaled` authenticates every packet with WireGuard/DISCO keys.
          from: [{ ipBlock: { cidr: "0.0.0.0/0" } }],
          ports: [udp(1024, 65_535)],
        },
      ],
      egress: [
        dnsEgressRule(),
        kubernetesApiEgressRule(),
        tailscaleControlPlaneEgressRule(),
        {
          // Direct WireGuard / DISCO UDP NAT traversal (41641 + ephemeral
          // peer/NAT ports) to remote public peers, home LAN devices (macbook,
          // karpathy, jobs, desktop, cluster nodes), tailnet CGNAT, and node
          // Flannel bridge/VTEP interfaces (`torvalds` dials `10.244.2.1`).
          to: [
            publicAddressPeer(),
            homeLanPeer(),
            tailnetPeer(),
            ...clusterNodeBridgePeers(),
          ],
          ports: [udp(1024, 65_535)],
        },
        // Proxied Ingress and L4 Service traffic to pod-network backend
        // Services across namespaces; each target enforces its own Ingress
        // policy (`tailscaleIngressRule`).
        { to: [{ namespaceSelector: {} }] },
        // `homeassistant.tailnet-1a49.ts.net` and `scrypted.tailnet-1a49.ts.net`
        // forward to `hostNetwork: true` pods advertising `PROD_NODE_INTERNAL_IP`.
        homeAssistantEgressRule(),
        scryptedEgressRule(),
      ],
    },
  });
}

/** Objects the root renders beside the Application; the `tailscale-companion` companion chart renders the same objects under transition rendering. */
export function createTailscaleResources(chart: Chart): void {
  onePasswordSecret(
    chart,
    "tailscale-operator-oauth-onepassword",
    "mboftvs4fyptyqvg3anrfjy6vu",
    { name: "operator-oauth", namespace: "tailscale" },
  );

  createTailscaleNetworkPolicies(chart);
}

export function createTailscaleApp(chart: Chart) {
  createTailscaleProxyClasses(chart);
  createTailscaleResources(chart);

  const operatorPin = splitImagePin("tailscale/k8s-operator");
  const proxyPin = splitImagePin("tailscale/tailscale");

  const tailscaleValues: HelmValuesForChart<"tailscale-operator"> = {
    operatorConfig: {
      image: {
        tag: operatorPin.tag,
        digest: operatorPin.digest,
      },
      resources: {
        requests: { cpu: "50m", memory: "128Mi" },
      },
    },
    proxyConfig: {
      defaultProxyClass: "standard",
      image: {
        tag: proxyPin.tag,
        digest: proxyPin.digest,
      },
    },
  };

  return helmApplication(chart, {
    name: "tailscale",
    namespace: "tailscale",
    chart: "tailscale-operator",
    repoUrl: "https://pkgs.tailscale.com/helmcharts",
    targetRevision: versions["tailscale-operator"],
    valuesObject: tailscaleValues,
    syncPolicy: {
      automated: { enabled: true },
      syncOptions: ["CreateNamespace=true"],
    },
  });
}
