import type { Chart } from "cdk8s";
import { createFirstPartyApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";

export function createAntispamApp(chart: Chart) {
  return createFirstPartyApplication(chart, {
    name: "antispam",
    namespace: "antispam",
    syncPolicy: {
      automated: { enabled: true },
      syncOptions: ["CreateNamespace=true"],
    },
  });
}
