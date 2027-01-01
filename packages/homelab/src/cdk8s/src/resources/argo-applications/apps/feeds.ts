import type { Chart } from "cdk8s";
import { createFirstPartyApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";

export function createFeedsApp(chart: Chart) {
  return createFirstPartyApplication(chart, {
    name: "feeds",
    namespace: "feeds",
    syncPolicy: {
      automated: { enabled: true },
      syncOptions: ["CreateNamespace=true"],
    },
  });
}
