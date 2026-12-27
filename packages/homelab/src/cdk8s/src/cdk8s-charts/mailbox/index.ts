import type { App } from "cdk8s";
import { Chart } from "cdk8s";
import { Namespace } from "cdk8s-plus-31";
import { closeActivationGate } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/activation.ts";
import {
  MAILBOX_ACTIVE,
  createMailboxDeployment,
} from "@shepherdjerred/homelab/cdk8s/src/resources/mailbox/index.ts";

/** Prepared service: the chart is published inactive until its gate opens. */
export function createMailboxChart(app: App, active = MAILBOX_ACTIVE) {
  const chart = new Chart(app, "mailbox", {
    namespace: "mailbox",
    disableResourceNameHashes: true,
  });
  if (!active) return closeActivationGate(chart);
  new Namespace(chart, "mailbox-namespace", { metadata: { name: "mailbox" } });
  createMailboxDeployment(chart);
  return chart;
}
