import type { Chart } from "cdk8s";
import { createFirstPartyApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";
import { MAILBOX_ACTIVE } from "@shepherdjerred/homelab/cdk8s/src/resources/mailbox/index.ts";

export function createMailboxApp(chart: Chart, active = MAILBOX_ACTIVE) {
  if (!active) return;
  return createFirstPartyApplication(chart, {
    name: "mailbox",
    namespace: "mailbox",
    syncPolicy: {
      automated: { enabled: true },
      syncOptions: ["CreateNamespace=true"],
    },
  });
}
