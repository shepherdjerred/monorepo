import type { Chart } from "cdk8s";
import { createFirstPartyApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";

export function createCiCacheApp(chart: Chart) {
  return createFirstPartyApplication(chart, {
    name: "ci-cache",
    namespace: "ci-cache",
    syncPolicy: {
      automated: { enabled: true },
      syncOptions: ["CreateNamespace=true"],
    },
  });
}
