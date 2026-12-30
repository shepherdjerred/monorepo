import type { App } from "cdk8s";
import { Chart } from "cdk8s";
import { Namespace } from "cdk8s-plus-31";
import { closeActivationGate } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/activation.ts";
import {
  SUPPORT_ACTIVE,
  createSupportDeployment,
} from "@shepherdjerred/homelab/cdk8s/src/resources/support/index.ts";
import { SUPPORT_GITHUB_ACTIVE } from "@shepherdjerred/homelab/cdk8s/src/resources/support/github-credentials.ts";

/** Prepared service: the chart is published inactive until its gate opens. */
export function createSupportChart(
  app: App,
  active = SUPPORT_ACTIVE,
  supportGitHubActive = SUPPORT_GITHUB_ACTIVE,
) {
  const chart = new Chart(app, "support", {
    namespace: "support",
    disableResourceNameHashes: true,
  });
  if (!active) return closeActivationGate(chart);
  new Namespace(chart, "support-namespace", { metadata: { name: "support" } });
  createSupportDeployment(chart, supportGitHubActive);
  return chart;
}
