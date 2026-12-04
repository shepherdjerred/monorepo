import type { Chart } from "cdk8s";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import type { HelmValuesForChart } from "@shepherdjerred/homelab/cdk8s/src/misc/typed-helm-parameters.ts";
import { helmApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";
import { createClusterCertificateAuthority } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/platform/cluster-pki.ts";

export function createCertManagerApp(chart: Chart) {
  createClusterCertificateAuthority(chart);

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
      automated: { enabled: true },
      syncOptions: ["CreateNamespace=true"],
    },
  });
}
