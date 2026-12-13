import type { Chart } from "cdk8s";
import { createFirstPartyApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";
import { STORM_ACCOUNT_ACTIVE } from "@shepherdjerred/homelab/cdk8s/src/resources/storm-account/index.ts";

export function createStormAccountApp(
  chart: Chart,
  active = STORM_ACCOUNT_ACTIVE,
) {
  if (!active) return;
  return createFirstPartyApplication(chart, {
    name: "storm-account",
    namespace: "storm-account",
    syncPolicy: {
      automated: { enabled: true },
      syncOptions: ["CreateNamespace=true"],
    },
  });
}
