import type { App } from "cdk8s";
import { Chart } from "cdk8s";
import { createBuildkitdDeployment } from "@shepherdjerred/homelab/cdk8s/src/resources/buildkitd.ts";
import {
  deliveryActivation,
  imageRefreshBoundaryActivation,
  type DeliveryActivation,
} from "@shepherdjerred/homelab/cdk8s/src/resources/delivery/activation.ts";

export function createBuildkitdChart(
  app: App,
  activation: DeliveryActivation | undefined = deliveryActivation(),
) {
  const chart = new Chart(app, "buildkitd", {
    namespace: "buildkitd",
    disableResourceNameHashes: true,
  });

  createBuildkitdDeployment(chart, {
    imageRefreshEnabled:
      imageRefreshBoundaryActivation(activation) !== undefined,
  });
  return chart;
}
