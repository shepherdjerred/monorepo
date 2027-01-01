import type { Chart } from "cdk8s";
import { createFirstPartyApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";

export function createTestEngineApp(chart: Chart) {
  return createFirstPartyApplication(chart, {
    name: "test-engine",
    namespace: "test-engine",
    syncPolicy: {
      automated: { enabled: true },
      syncOptions: ["CreateNamespace=true"],
    },
  });
}
