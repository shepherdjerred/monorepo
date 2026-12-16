import { JsonPatch, type Chart } from "cdk8s";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import {
  Certificate,
  CertificateSpecPrivateKeyAlgorithm,
  CertificateSpecPrivateKeyRotationPolicy,
  CertificateSpecUsages,
  ClusterIssuer,
  Issuer,
} from "@shepherdjerred/homelab/cdk8s/generated/imports/cert-manager.io.ts";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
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

export const HOMELAB_CLUSTER_CA_SECRET = "homelab-cluster-ca";
export const HOMELAB_CLUSTER_ISSUER_NAME = "homelab-ca-issuer";
export const HOMELAB_CLUSTER_CA_FILE = "ca.crt";
export const HOMELAB_CLUSTER_TLS_CERTIFICATE_FILE = "tls.crt";
export const HOMELAB_CLUSTER_TLS_PRIVATE_KEY_FILE = "tls.key";

export type HomelabIssuedCertificateOptions = {
  name: string;
  namespace: string;
  secretName: string;
  commonName: string;
  dnsNames: string[];
  annotations?: Record<string, string>;
};

// Leaf certificates issued by the cluster CA. Clients must trust ca.crt from
// the resulting secret (the stable CA), never tls.crt, which rotates.
export function createHomelabIssuedCertificate(
  chart: Chart,
  id: string,
  options: HomelabIssuedCertificateOptions,
): Certificate {
  return new Certificate(chart, id, {
    metadata: {
      name: options.name,
      namespace: options.namespace,
      annotations: options.annotations,
    },
    spec: {
      secretName: options.secretName,
      commonName: options.commonName,
      dnsNames: options.dnsNames,
      duration: "8760h",
      renewBefore: "720h",
      issuerRef: {
        name: HOMELAB_CLUSTER_ISSUER_NAME,
        kind: "ClusterIssuer",
      },
      privateKey: {
        algorithm: CertificateSpecPrivateKeyAlgorithm.ECDSA,
        size: 256,
        rotationPolicy: CertificateSpecPrivateKeyRotationPolicy.ALWAYS,
      },
      usages: [
        CertificateSpecUsages.SERVER_AUTH,
        CertificateSpecUsages.DIGITAL_SIGNATURE,
        CertificateSpecUsages.KEY_ENCIPHERMENT,
      ],
    },
  });
}

/** The self-signed bootstrap Issuer, the stable cluster CA and its ClusterIssuer. */
export function createClusterCertificateAuthority(chart: Chart): void {
  new Issuer(chart, "cert-manager-self-signed-issuer", {
    metadata: {
      name: "cert-manager-self-signed",
      namespace: "cert-manager",
    },
    spec: { selfSigned: {} },
  });

  // Stable cluster CA. rotationPolicy is pinned to Never: cert-manager >=v1.18
  // defaults to Always, which would regenerate the trust anchor on every
  // renewal and break every client that mounted ca.crt.
  new Certificate(chart, "homelab-cluster-ca-certificate", {
    metadata: {
      name: HOMELAB_CLUSTER_CA_SECRET,
      namespace: "cert-manager",
    },
    spec: {
      secretName: HOMELAB_CLUSTER_CA_SECRET,
      commonName: "homelab-cluster-ca",
      isCa: true,
      duration: "87600h",
      renewBefore: "720h",
      issuerRef: { name: "cert-manager-self-signed", kind: "Issuer" },
      privateKey: {
        algorithm: CertificateSpecPrivateKeyAlgorithm.ECDSA,
        size: 256,
        rotationPolicy: CertificateSpecPrivateKeyRotationPolicy.NEVER,
      },
      usages: [CertificateSpecUsages.CERT_SIGN, CertificateSpecUsages.CRL_SIGN],
    },
  });

  // ClusterIssuer is cluster-scoped. The containing apps chart is namespaced,
  // so remove its inherited namespace from this cluster-scoped manifest.
  const homelabCaClusterIssuer = new ClusterIssuer(
    chart,
    "homelab-ca-cluster-issuer",
    {
      metadata: {
        name: HOMELAB_CLUSTER_ISSUER_NAME,
      },
      spec: {
        ca: { secretName: HOMELAB_CLUSTER_CA_SECRET },
      },
    },
  );
  homelabCaClusterIssuer.addJsonPatch(JsonPatch.remove("/metadata/namespace"));
}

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

  return helmApplication(chart, {
    name: "cert-manager",
    namespace: "cert-manager",
    chart: "cert-manager",
    // https://artifacthub.io/packages/search?org=cert-manager
    repoUrl: "https://charts.jetstack.io",
    targetRevision: versions["cert-manager"],
    valuesObject: certManagerValues,
    syncPolicy: {
      automated: { enabled: true, selfHeal: true },
      syncOptions: ["CreateNamespace=true"],
    },
  });
}
