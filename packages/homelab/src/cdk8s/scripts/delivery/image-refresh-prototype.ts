import { App } from "cdk8s";
import { z } from "zod";
import { createDeliveryChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/platform/delivery.ts";
import { createDeliveryControlPlaneChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/platform/delivery-control-plane.ts";
import { createBuildkitdChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/platform/buildkitd.ts";
import {
  deliveryActivation,
  deliveryExecutorActivation,
} from "@shepherdjerred/homelab/cdk8s/src/resources/delivery/activation.ts";
import { resetProbeRegistry } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/probe-registry.ts";
import {
  prepareDockerHubPullSecrets,
  attachDockerHubPullSecrets,
} from "@shepherdjerred/homelab/cdk8s/src/dockerhub-pull-secrets.ts";
import { applyOrdinaryDeliveryImageBindings } from "@shepherdjerred/homelab/cdk8s/src/ordinary-delivery-image-bindings.ts";
import { applyApplicationReleasePolicy } from "@shepherdjerred/homelab/cdk8s/src/application-release-policy.ts";

const target = z
  .enum(["delivery", "delivery-control-plane", "buildkitd"])
  .parse(process.argv[2]);
const runner = `docker.io/shepherdjerred/ci-base@sha256:${"f".repeat(64)}`;
function prototype(image?: string) {
  resetProbeRegistry();
  const app = new App();
  const chart =
    target === "delivery"
      ? createDeliveryChart(app, deliveryActivation(image))
      : target === "delivery-control-plane"
        ? createDeliveryControlPlaneChart(
            app,
            deliveryExecutorActivation(image),
          )
        : createBuildkitdChart(app, deliveryActivation(image));
  prepareDockerHubPullSecrets(app);
  applyOrdinaryDeliveryImageBindings(app);
  attachDockerHubPullSecrets(app);
  applyApplicationReleasePolicy(app);
  const resources: unknown[] = chart.toJson();
  return resources;
}
process.stdout.write(
  JSON.stringify({ before: prototype(), after: prototype(runner) }),
);
