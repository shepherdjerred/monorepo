import type { Chart } from "cdk8s";
import { createFirstPartyApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";

export function createArtifactsApp(chart: Chart) {
  return createFirstPartyApplication(chart, {
    name: "artifacts",
    namespace: "artifacts",
    syncPolicy: {
      automated: { enabled: true },
      syncOptions: ["CreateNamespace=true"],
    },
  });
}
