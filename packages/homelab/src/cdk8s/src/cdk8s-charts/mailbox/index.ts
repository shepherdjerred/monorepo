import type { App } from "cdk8s";
import { Chart } from "cdk8s";
import { Namespace } from "cdk8s-plus-31";
import { createMailboxDeployment } from "@shepherdjerred/homelab/cdk8s/src/resources/mailbox/index.ts";

export function createMailboxChart(app: App) {
  const chart = new Chart(app, "mailbox", {
    namespace: "mailbox",
    disableResourceNameHashes: true,
  });
  new Namespace(chart, "mailbox-namespace", { metadata: { name: "mailbox" } });
  createMailboxDeployment(chart);
  return chart;
}
