import { App } from "cdk8s";
import { expect, test } from "vitest";
import { z } from "zod";
import { createBuildkitdChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/platform/buildkitd.ts";
import { createDeliveryChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/platform/delivery.ts";
import { createDeliveryControlPlaneChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/platform/delivery-control-plane.ts";
import { resetProbeRegistry } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/probe-registry.ts";
import {
  deliveryActivation,
  deliveryExecutorActivation,
} from "./activation.ts";

test("one qualified runner enables matching API trust, admission and BuildKit ingress", () => {
  const image = `docker.io/shepherdjerred/ci-base@sha256:${"a".repeat(64)}`;
  const api = deliveryActivation(image);
  const executor = deliveryExecutorActivation(image);
  expect(api).toBeDefined();
  expect(executor).toBeDefined();
  resetProbeRegistry();
  const apiResources = createDeliveryChart(new App(), api).toJson();
  const boundary = createDeliveryControlPlaneChart(
    new App(),
    executor,
  ).toJson();
  const buildkit = createBuildkitdChart(new App(), api).toJson();
  expect(
    apiResources.find(
      (r) =>
        r.kind === "ConfigMap" &&
        r.metadata.name === "delivery-image-refresh-runner",
    ),
  ).toMatchObject({ data: { "runner-image": image } });
  const policies = boundary.filter(
    (r) =>
      r.kind === "ValidatingAdmissionPolicy" &&
      r.metadata.name.includes("image-refresh"),
  );
  expect(policies.length).toBe(2);
  for (const policy of policies)
    expect(JSON.stringify(policy)).toContain(image);
  expect(JSON.stringify(buildkit)).toContain("delivery-image-refresh-jobs");
});

test("rotating the approved runner changes the Delivery pod template", () => {
  const images = ["a", "b"].map(
    (value) => `docker.io/shepherdjerred/ci-base@sha256:${value.repeat(64)}`,
  );
  const templates = images.map((image) => {
    resetProbeRegistry();
    const deployment = createDeliveryChart(new App(), deliveryActivation(image))
      .toJson()
      .find((resource) => resource.kind === "Deployment");
    expect(deployment).toMatchObject({
      spec: {
        template: {
          metadata: {
            annotations: { "delivery.sjer.red/image-refresh-runner": image },
          },
        },
      },
    });
    return z
      .object({ spec: z.object({ template: z.unknown() }) })
      .parse(deployment).spec.template;
  });
  expect(templates[0]).not.toEqual(templates[1]);
});

test("unqualified runner cannot activate any of the protected charts", () => {
  const api = deliveryActivation("ci-base:latest");
  const executor = deliveryExecutorActivation("ci-base:latest");
  resetProbeRegistry();
  expect(() => createDeliveryChart(new App(), api)).toThrow();
  expect(() => createDeliveryControlPlaneChart(new App(), executor)).toThrow();
  expect(() => createBuildkitdChart(new App(), api)).toThrow();
  expect(
    JSON.stringify(
      createBuildkitdChart(new App(), deliveryActivation()).toJson(),
    ),
  ).not.toContain("delivery-image-refresh-jobs");
});
