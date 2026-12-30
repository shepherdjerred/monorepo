import type { Chart } from "cdk8s";
import { createFirstPartyApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";
import { SUPPORT_ACTIVE } from "@shepherdjerred/homelab/cdk8s/src/resources/support/index.ts";

export function createSupportApp(chart: Chart, active = SUPPORT_ACTIVE) {
  if (!active) return;
  return createFirstPartyApplication(chart, {
    name: "support",
    namespace: "support",
    syncPolicy: {
      automated: { enabled: true },
      syncOptions: ["CreateNamespace=true"],
    },
  });
}
