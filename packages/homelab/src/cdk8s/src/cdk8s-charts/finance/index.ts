import type { App } from "cdk8s";
import { Chart } from "cdk8s";
import { Namespace } from "cdk8s-plus-31";
import { closeActivationGate } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/activation.ts";
import {
  FINANCE_ACTIVE,
  createFinanceDeployment,
} from "@shepherdjerred/homelab/cdk8s/src/resources/finance/index.ts";
import {
  FINANCE_COLLECTOR_ACTIVE,
  createFinanceCollector,
} from "@shepherdjerred/homelab/cdk8s/src/resources/finance/collector.ts";

/** Prepared service: the chart is published inactive until its gate opens. */
export function createFinanceChart(
  app: App,
  active = FINANCE_ACTIVE,
  collectorActive = FINANCE_COLLECTOR_ACTIVE,
) {
  const chart = new Chart(app, "finance", {
    namespace: "finance",
    disableResourceNameHashes: true,
  });
  if (!active) return closeActivationGate(chart);
  new Namespace(chart, "finance-namespace", { metadata: { name: "finance" } });
  createFinanceDeployment(chart);
  if (collectorActive) createFinanceCollector(chart);
  return chart;
}
