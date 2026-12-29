import type { Chart } from "cdk8s";
import { createFirstPartyApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";
import { FINANCE_ACTIVE } from "@shepherdjerred/homelab/cdk8s/src/resources/finance/index.ts";

export function createFinanceApp(chart: Chart, active = FINANCE_ACTIVE) {
  if (!active) return;
  return createFirstPartyApplication(chart, {
    name: "finance",
    namespace: "finance",
    syncPolicy: {
      automated: { enabled: true },
      syncOptions: ["CreateNamespace=true"],
    },
  });
}
