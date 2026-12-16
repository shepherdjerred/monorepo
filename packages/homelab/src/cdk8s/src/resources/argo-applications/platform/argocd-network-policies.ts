import type { Chart } from "cdk8s";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import {
  blackboxProbeIngressRule,
  cloudflareTunnelIngressRule,
  dnsEgressRule,
  externalHttpsEgressRule,
  kubernetesApiEgressRule,
  nsPeer,
  prometheusIngressRule,
  tailnetHttpsEgressRule,
  tailscaleIngressRule,
  tcp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";

type ArgoCdComponent =
  | "application-controller"
  | "applicationset-controller"
  | "dex-server"
  | "notifications-controller"
  | "redis"
  | "redis-secret-init"
  | "repo-server"
  | "server";

function argoCdComponentSelector(component: ArgoCdComponent) {
  return {
    matchLabels: {
      "app.kubernetes.io/component": component,
      "app.kubernetes.io/instance": "argocd",
    },
  };
}

function argoCdComponentPeer(component: ArgoCdComponent) {
  return {
    podSelector: argoCdComponentSelector(component),
  };
}

/**
 * Per-component Ingress and Egress NetworkPolicies for every workload in the
 * `argocd` namespace (the 7 steady-state components plus the transient
 * `argocd-redis-secret-init` pre-install/pre-upgrade hook Job).
 *
 * Rendered by `createArgoCdResources` into both the root chart and the
 * byte-identical `argocd-companion` chart. Paired with
 * `global.networkPolicy.create: false` in the upstream `argo-cd` Helm values
 * so the chart's additive wide-open Ingress-only policies (notably
 * `argocd-server` with `ingress: [{}]`) do not override these boundaries.
 */
export function createArgoCdNetworkPolicies(chart: Chart): void {
  // Application controller: reconciles every ArgoCD Application against the
  // Kubernetes API, renders manifests via repo-server, caches state in Redis,
  // and exposes Prometheus metrics on 8082.
  new KubeNetworkPolicy(chart, "argocd-application-controller-netpol", {
    metadata: {
      name: "argocd-application-controller-netpol",
      namespace: "argocd",
    },
    spec: {
      podSelector: argoCdComponentSelector("application-controller"),
      policyTypes: ["Ingress", "Egress"],
      ingress: [prometheusIngressRule([8082])],
      egress: [
        dnsEgressRule(),
        kubernetesApiEgressRule(),
        { to: [argoCdComponentPeer("repo-server")], ports: [tcp(8081)] },
        { to: [argoCdComponentPeer("redis")], ports: [tcp(6379)] },
      ],
    },
  });

  // ApplicationSet controller: watches ApplicationSets via the Kubernetes API,
  // calls repo-server and Redis, reaches external Git/SCM APIs over public
  // HTTPS if configured, and exposes Prometheus metrics on 8080.
  new KubeNetworkPolicy(chart, "argocd-applicationset-controller-netpol", {
    metadata: {
      name: "argocd-applicationset-controller-netpol",
      namespace: "argocd",
    },
    spec: {
      podSelector: argoCdComponentSelector("applicationset-controller"),
      policyTypes: ["Ingress", "Egress"],
      ingress: [prometheusIngressRule([8080])],
      egress: [
        dnsEgressRule(),
        kubernetesApiEgressRule(),
        { to: [argoCdComponentPeer("repo-server")], ports: [tcp(8081)] },
        { to: [argoCdComponentPeer("redis")], ports: [tcp(6379)] },
        externalHttpsEgressRule(),
      ],
    },
  });

  // Dex server: serves HTTP (5556) and gRPC (5557) solely to argocd-server and
  // metrics (5558) to Prometheus; watches argocd-cm/argocd-secret via K8s API
  // and can dial public HTTPS OIDC providers if configured.
  new KubeNetworkPolicy(chart, "argocd-dex-server-netpol", {
    metadata: {
      name: "argocd-dex-server-netpol",
      namespace: "argocd",
    },
    spec: {
      podSelector: argoCdComponentSelector("dex-server"),
      policyTypes: ["Ingress", "Egress"],
      ingress: [
        {
          from: [argoCdComponentPeer("server")],
          ports: [tcp(5556), tcp(5557)],
        },
        prometheusIngressRule([5558]),
      ],
      egress: [
        dnsEgressRule(),
        kubernetesApiEgressRule(),
        externalHttpsEgressRule(),
      ],
    },
  });

  // Notifications controller: watches Applications and ConfigMaps via K8s API,
  // resolves templates via repo-server (8081), delivers webhooks over public
  // HTTPS (443), and exposes metrics on 9001.
  new KubeNetworkPolicy(chart, "argocd-notifications-controller-netpol", {
    metadata: {
      name: "argocd-notifications-controller-netpol",
      namespace: "argocd",
    },
    spec: {
      podSelector: argoCdComponentSelector("notifications-controller"),
      policyTypes: ["Ingress", "Egress"],
      ingress: [prometheusIngressRule([9001])],
      egress: [
        dnsEgressRule(),
        kubernetesApiEgressRule(),
        { to: [argoCdComponentPeer("repo-server")], ports: [tcp(8081)] },
        externalHttpsEgressRule(),
      ],
    },
  });

  // Redis (+ redis-exporter sidecar on loopback localhost:6379 -> 9121):
  // accepts cache connections on 6379 from the four ArgoCD Redis clients and
  // metrics scrapes on 9121 from Prometheus.
  new KubeNetworkPolicy(chart, "argocd-redis-netpol", {
    metadata: {
      name: "argocd-redis-netpol",
      namespace: "argocd",
    },
    spec: {
      podSelector: argoCdComponentSelector("redis"),
      policyTypes: ["Ingress", "Egress"],
      ingress: [
        {
          from: [
            argoCdComponentPeer("application-controller"),
            argoCdComponentPeer("applicationset-controller"),
            argoCdComponentPeer("repo-server"),
            argoCdComponentPeer("server"),
          ],
          ports: [tcp(6379)],
        },
        prometheusIngressRule([9121]),
      ],
      egress: [dnsEgressRule()],
    },
  });

  // Pre-install / pre-upgrade hook Job that seeds the `argocd-redis` Secret
  // via the Kubernetes API; accepts no ingress.
  new KubeNetworkPolicy(chart, "argocd-redis-secret-init-netpol", {
    metadata: {
      name: "argocd-redis-secret-init-netpol",
      namespace: "argocd",
    },
    spec: {
      podSelector: argoCdComponentSelector("redis-secret-init"),
      policyTypes: ["Ingress", "Egress"],
      ingress: [],
      egress: [dnsEgressRule(), kubernetesApiEgressRule()],
    },
  });

  // Repo server: renders Git/Helm/OCI manifests for the four ArgoCD clients on
  // 8081 and serves metrics on 8084. Caches rendered manifests in Redis (6379),
  // fetches upstream Helm/Git/OCI charts over public HTTPS (443), and fetches
  // first-party charts from `https://charts.tailnet-1a49.ts.net` (tailnet CGNAT
  // 443) or direct in-cluster `charts.charts:7370`.
  new KubeNetworkPolicy(chart, "argocd-repo-server-netpol", {
    metadata: {
      name: "argocd-repo-server-netpol",
      namespace: "argocd",
    },
    spec: {
      podSelector: argoCdComponentSelector("repo-server"),
      policyTypes: ["Ingress", "Egress"],
      ingress: [
        {
          from: [
            argoCdComponentPeer("application-controller"),
            argoCdComponentPeer("applicationset-controller"),
            argoCdComponentPeer("notifications-controller"),
            argoCdComponentPeer("server"),
          ],
          ports: [tcp(8081)],
        },
        prometheusIngressRule([8084]),
      ],
      egress: [
        dnsEgressRule(),
        { to: [argoCdComponentPeer("redis")], ports: [tcp(6379)] },
        externalHttpsEgressRule(),
        tailnetHttpsEgressRule(),
        { to: [nsPeer("charts")], ports: [tcp(7370)] },
      ],
    },
  });

  // ArgoCD API/UI server: serves HTTPS/gRPC on pod port 8080 (Service 80/443)
  // to the Tailscale proxy (`argocd.tailnet-1a49.ts.net`), Cloudflare Tunnel
  // (`argocd.sjer.red`, which also carries Delivery and Temporal audit API
  // traffic), and blackbox-exporter health probes, plus Prometheus metrics on
  // 8083. Talks to K8s API, repo-server, Redis, and Dex.
  new KubeNetworkPolicy(chart, "argocd-server-netpol", {
    metadata: {
      name: "argocd-server-netpol",
      namespace: "argocd",
    },
    spec: {
      podSelector: argoCdComponentSelector("server"),
      policyTypes: ["Ingress", "Egress"],
      ingress: [
        tailscaleIngressRule([8080]),
        cloudflareTunnelIngressRule([8080]),
        blackboxProbeIngressRule(8080),
        prometheusIngressRule([8083]),
      ],
      egress: [
        dnsEgressRule(),
        kubernetesApiEgressRule(),
        { to: [argoCdComponentPeer("repo-server")], ports: [tcp(8081)] },
        { to: [argoCdComponentPeer("redis")], ports: [tcp(6379)] },
        {
          to: [argoCdComponentPeer("dex-server")],
          ports: [tcp(5556), tcp(5557)],
        },
      ],
    },
  });
}
