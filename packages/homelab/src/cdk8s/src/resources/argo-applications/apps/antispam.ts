import type { Chart } from "cdk8s";
import { createFirstPartyApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";
import { ANTISPAM_ACTIVE } from "@shepherdjerred/homelab/cdk8s/src/resources/antispam/index.ts";

export function createAntispamApp(chart: Chart, active = ANTISPAM_ACTIVE) {
  if (!active) return;
  return createFirstPartyApplication(chart, {
    name: "antispam",
    namespace: "antispam",
    syncPolicy: {
      automated: { enabled: true },
      syncOptions: ["CreateNamespace=true"],
    },
  });
}
