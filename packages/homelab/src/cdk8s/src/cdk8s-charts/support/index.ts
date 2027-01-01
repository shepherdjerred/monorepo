import type { App } from "cdk8s";
import { Chart } from "cdk8s";
import { Namespace } from "cdk8s-plus-31";
import { createSupportDeployment } from "@shepherdjerred/homelab/cdk8s/src/resources/support/index.ts";
import { SUPPORT_GITHUB_ACTIVE } from "@shepherdjerred/homelab/cdk8s/src/resources/support/github-credentials.ts";

export function createSupportChart(
  app: App,
  supportGitHubActive = SUPPORT_GITHUB_ACTIVE,
) {
  const chart = new Chart(app, "support", {
    namespace: "support",
    disableResourceNameHashes: true,
  });
  new Namespace(chart, "support-namespace", { metadata: { name: "support" } });
  createSupportDeployment(chart, supportGitHubActive);
  return chart;
}
