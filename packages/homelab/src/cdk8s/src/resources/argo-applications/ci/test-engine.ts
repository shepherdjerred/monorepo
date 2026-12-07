import type { Chart } from "cdk8s";
import { createFirstPartyApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";
import { TEST_ENGINE_ACTIVE } from "@shepherdjerred/homelab/cdk8s/src/resources/test-engine/index.ts";

export function createTestEngineApp(chart: Chart, active = TEST_ENGINE_ACTIVE) {
  if (!active) return;
  return createFirstPartyApplication(chart, {
    name: "test-engine",
    namespace: "test-engine",
    syncPolicy: {
      automated: { enabled: true },
      syncOptions: ["CreateNamespace=true"],
    },
  });
}
