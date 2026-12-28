import type { Chart } from "cdk8s";
import type { HelmValuesForChart } from "@shepherdjerred/homelab/cdk8s/src/misc/typed-helm-parameters.ts";
import { helmApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";
import {
  chartRevision,
  splitImagePin,
} from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/image-pins.ts";

/**
 * trust-manager reads Bundle sources from this namespace only. It is
 * cert-manager's namespace, where the root CA secrets live.
 */
export const TRUST_MANAGER_TRUST_NAMESPACE = "cert-manager";

/**
 * trust-manager distributes the homelab root CA bundle (`homelab-ca-bundle`)
 * to every namespace.
 */
export function createTrustManagerApp(chart: Chart) {
  const values: HelmValuesForChart<"trust-manager"> = {
    crds: { enabled: true, keep: true },
    // No Bundle asks for the public web PKI; skip the package init container.
    defaultPackage: { enabled: false },
    // A root that has expired can verify nothing, so drop it from every target
    // instead of shipping it until a generation is retired.
    filterExpiredCertificates: { enabled: true },
    // Targets are ConfigMaps: a bundle holds only public certificates.
    secretTargets: { enabled: false },
    // Baseline requests (no limits), matching cert-manager's controllers.
    resources: { requests: { cpu: "10m", memory: "64Mi" } },
    app: {
      trust: { namespace: TRUST_MANAGER_TRUST_NAMESPACE },
      metrics: {
        service: {
          servicemonitor: {
            enabled: true,
            // Prometheus selects ServiceMonitors by this label.
            labels: { release: "prometheus" },
          },
        },
      },
    },
  };

  const imagePin = splitImagePin("jetstack/trust-manager");

  return helmApplication(chart, {
    // Delivery keeps the retired trust-manager Application bound to its old
    // environment. This Application uses a new name with the same Helm release.
    name: "cluster-trust-manager",
    namespace: TRUST_MANAGER_TRUST_NAMESPACE,
    chart: "trust-manager",
    helm: { releaseName: "trust-manager" },
    // https://artifacthub.io/packages/helm/cert-manager/trust-manager
    repoUrl: "quay.io/jetstack/charts",
    targetRevision: chartRevision("trust-manager"),
    uncheckedValuesObject: {
      ...values,
      image: { tag: imagePin.tag, digest: imagePin.digest },
    },
    syncPolicy: {
      automated: { enabled: true, selfHeal: true },
      syncOptions: ["CreateNamespace=true"],
    },
  });
}
