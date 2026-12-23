import type { Chart } from "cdk8s";
import { createFirstPartyApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";
import { ORANGE_ACTIVE } from "@shepherdjerred/homelab/cdk8s/src/resources/orange/index.ts";

export function createOrangeApp(chart: Chart, active = ORANGE_ACTIVE) {
  if (!active) return;
  return createFirstPartyApplication(chart, {
    name: "orange",
    namespace: "orange",
    syncPolicy: {
      automated: { enabled: true },
      syncOptions: ["CreateNamespace=true"],
    },
  });
}
