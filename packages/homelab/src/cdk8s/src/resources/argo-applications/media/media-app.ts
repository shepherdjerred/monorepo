import type { Chart } from "cdk8s";
import { createFirstPartyApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";

export function createMediaAppApp(chart: Chart) {
  return createFirstPartyApplication(chart, {
    name: "media-app",
    namespace: "media",
    syncPolicy: {
      automated: { enabled: true },
      syncOptions: ["CreateNamespace=true", "ServerSideApply=true"],
    },
  });
}
