import type { Chart } from "cdk8s";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import type { HelmValuesForChart } from "@shepherdjerred/homelab/cdk8s/src/misc/typed-helm-parameters.ts";
import {
  controlPlaneIngressRule,
  dnsEgressRule,
  kubernetesApiEgressRule,
  prometheusIngressRule,
  publicAddressPeer,
  tcp,
  udp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { helmApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";
import { createClusterCertificateAuthority } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/platform/cluster-pki.ts";
import {
  chartRevision,
  splitImagePin,
} from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/image-pins.ts";

/**
 * Covers both `cert-manager` (controller, cainjector, webhook, startupapicheck)
 * and `trust-manager` in the `cert-manager` namespace: Prometheus metrics on
 * 9402, Kubernetes API egress, ACME/DNS-01 public egress on the controller,
 * and kube-apiserver webhook ingress on 10250 (`cert-manager-webhook`) and
 * 6443 (`trust-manager`).
 */
export function createCertManagerNetworkPolicies(chart: Chart): void {
  new KubeNetworkPolicy(chart, "cert-manager-netpol", {
    metadata: {
      name: "cert-manager-netpol",
      namespace: "cert-manager",
    },
    spec: {
      podSelector: {},
      policyTypes: ["Ingress", "Egress"],
      ingress: [prometheusIngressRule([9402])],
      egress: [dnsEgressRule(), kubernetesApiEgressRule()],
    },
  });

  new KubeNetworkPolicy(chart, "cert-manager-controller-egress-netpol", {
    metadata: {
      name: "cert-manager-controller-egress-netpol",
      namespace: "cert-manager",
    },
    spec: {
      podSelector: {
        matchLabels: {
          "app.kubernetes.io/name": "cert-manager",
          "app.kubernetes.io/component": "controller",
        },
      },
      policyTypes: ["Egress"],
      egress: [
        dnsEgressRule(),
        {
          to: [publicAddressPeer()],
          ports: [tcp(443), tcp(80), udp(53), tcp(53)],
        },
      ],
    },
  });

  new KubeNetworkPolicy(chart, "cert-manager-webhook-ingress-netpol", {
    metadata: {
      name: "cert-manager-webhook-ingress-netpol",
      namespace: "cert-manager",
    },
    spec: {
      podSelector: {
        matchLabels: {
          "app.kubernetes.io/name": "webhook",
          "app.kubernetes.io/component": "webhook",
        },
      },
      policyTypes: ["Ingress"],
      ingress: [controlPlaneIngressRule([10_250])],
    },
  });

  new KubeNetworkPolicy(chart, "trust-manager-webhook-ingress-netpol", {
    metadata: {
      name: "trust-manager-webhook-ingress-netpol",
      namespace: "cert-manager",
    },
    spec: {
      podSelector: {
        matchLabels: { "app.kubernetes.io/name": "trust-manager" },
      },
      policyTypes: ["Ingress"],
      ingress: [controlPlaneIngressRule([6443])],
    },
  });
}

export function createCertManagerApp(chart: Chart) {
  createClusterCertificateAuthority(chart);
  createCertManagerNetworkPolicies(chart);

  const certManagerValues: HelmValuesForChart<"cert-manager"> = {
    installCRDs: true,
    prometheus: {
      enabled: true,
      servicemonitor: {
        enabled: true,
        // Prometheus selects ServiceMonitors by this label.
        labels: { release: "prometheus" },
      },
    },
    // Baseline requests (no limits) so cert renewal isn't BestEffort.
    // All three components idle under 10m / 150Mi (30d); the controller's
    // 7d p95 working set is 53Mi (2026-10-31).
    resources: {
      requests: {
        cpu: "10m",
        memory: "64Mi",
      },
    },
    webhook: {
      resources: {
        requests: {
          cpu: "10m",
          memory: "64Mi",
        },
      },
    },
    cainjector: {
      resources: {
        requests: {
          cpu: "10m",
          memory: "128Mi",
        },
      },
    },
    startupapicheck: {
      resources: {
        requests: {
          cpu: "10m",
          memory: "32Mi",
        },
      },
    },
  };

  const controllerPin = splitImagePin("jetstack/cert-manager-controller");
  const webhookPin = splitImagePin("jetstack/cert-manager-webhook");
  const cainjectorPin = splitImagePin("jetstack/cert-manager-cainjector");
  const startupPin = splitImagePin("jetstack/cert-manager-startupapicheck");
  const acmesolverPin = splitImagePin("jetstack/cert-manager-acmesolver");

  return helmApplication(chart, {
    name: "cert-manager",
    namespace: "cert-manager",
    chart: "cert-manager",
    // https://artifacthub.io/packages/search?org=cert-manager
    repoUrl: "quay.io/jetstack/charts",
    targetRevision: chartRevision("cert-manager"),
    uncheckedValuesObject: {
      ...certManagerValues,
      image: { tag: controllerPin.tag, digest: controllerPin.digest },
      webhook: {
        ...certManagerValues.webhook,
        image: { tag: webhookPin.tag, digest: webhookPin.digest },
      },
      cainjector: {
        ...certManagerValues.cainjector,
        image: { tag: cainjectorPin.tag, digest: cainjectorPin.digest },
      },
      startupapicheck: {
        ...certManagerValues.startupapicheck,
        image: { tag: startupPin.tag, digest: startupPin.digest },
      },
      acmesolver: {
        image: { tag: acmesolverPin.tag, digest: acmesolverPin.digest },
      },
    },
    syncPolicy: {
      automated: { enabled: true, selfHeal: true },
      syncOptions: ["CreateNamespace=true"],
    },
  });
}
