import type { Chart } from "cdk8s";
import { createFirstPartyApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";
import { ANALYTICS_ACTIVE } from "@shepherdjerred/homelab/cdk8s/src/resources/analytics/index.ts";

export function createAnalyticsApp(chart: Chart, active = ANALYTICS_ACTIVE) {
  if (!active) return;
  return createFirstPartyApplication(chart, {
    name: "analytics",
    namespace: "analytics",
    syncPolicy: {
      automated: { enabled: true },
      syncOptions: ["CreateNamespace=true"],
    },
  });
}
