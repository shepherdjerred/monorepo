import type { Chart } from "cdk8s";
import { createFirstPartyApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";

export function createExperimentsApp(chart: Chart) {
  return createFirstPartyApplication(chart, {
    name: "experiments",
    namespace: "experiments",
    syncPolicy: {
      automated: { enabled: true },
      syncOptions: ["CreateNamespace=true"],
    },
  });
}
