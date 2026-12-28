import type { Chart } from "cdk8s";
import type { HelmValuesForChart } from "@shepherdjerred/homelab/cdk8s/src/misc/typed-helm-parameters.ts";
import { BLACKBOX_MODULES } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/blackbox-modules.ts";
import { helmApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";
import {
  chartRevision,
  splitImagePin,
} from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/image-pins.ts";

export function createBlackboxExporterApp(chart: Chart) {
  const imagePin = splitImagePin("prometheus/blackbox-exporter");
  const values: HelmValuesForChart<"prometheus-blackbox-exporter"> = {
    image: {
      tag: imagePin.tag,
      digest: imagePin.digest,
    },
    serviceMonitor: { enabled: true },
    resources: {
      requests: {
        cpu: "20m",
        memory: "64Mi",
      },
    },
    config: {
      modules: BLACKBOX_MODULES,
    },
  };

  return helmApplication(chart, {
    name: "blackbox-exporter",
    namespace: "prometheus",
    chart: "prometheus-blackbox-exporter",
    repoUrl: "ghcr.io/prometheus-community/charts",
    targetRevision: chartRevision("prometheus-blackbox-exporter"),
    valuesObject: values,
    helm: {
      releaseName: "prometheus-prometheus-blackbox-exporter",
    },
    syncPolicy: {
      automated: { enabled: true, selfHeal: true },
      syncOptions: ["CreateNamespace=true"],
    },
  });
}
