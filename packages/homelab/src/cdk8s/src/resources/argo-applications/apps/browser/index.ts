import type { Chart } from "cdk8s";
import { createFirstPartyApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";
import { BROWSER_ACTIVE } from "@shepherdjerred/homelab/cdk8s/src/resources/browser/index.ts";

export function createBrowserApp(chart: Chart, active = BROWSER_ACTIVE) {
  if (!active) return;
  return createFirstPartyApplication(chart, {
    name: "browser",
    namespace: "browser",
    syncPolicy: {
      automated: { enabled: true },
      syncOptions: ["CreateNamespace=true"],
    },
  });
}
