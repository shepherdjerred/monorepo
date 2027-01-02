import { App } from "cdk8s";
import { expect, test } from "vitest";
import { z } from "zod";
import { createSupportChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/support/index.ts";
import {
  findTemporalWorkerContainer,
  synthesizeTemporalResources,
} from "@shepherdjerred/homelab/cdk8s/src/temporal-test-resources.ts";

test("the shared GitHub gateway retains only its repository webhook binding", () => {
  const resources = synthesizeTemporalResources(
    ".test-synth-temporal-support-github",
  );
  const gateway = findTemporalWorkerContainer(
    resources,
    "temporal-temporal-gateway",
  ).container;
  expect(
    gateway.env
      .map(({ name }) => name)
      .filter((name) => name.includes("GITHUB")),
  ).toEqual(
    expect.arrayContaining(["GITHUB_WEBHOOK_SECRET", "GITHUB_WEBHOOK_PORT"]),
  );
  expect(JSON.stringify(resources)).not.toContain("SUPPORT_GITHUB_");
  expect(
    resources.some(({ metadata }) => metadata.name?.includes("support-github")),
  ).toBe(false);
  expect(
    resources.some(
      ({ metadata }) => metadata.name === "temporal-gateway-support-egress",
    ),
  ).toBe(false);

  const support = z
    .array(z.looseObject({ kind: z.string() }))
    .parse(createSupportChart(new App()).toJson());
  const supportDeployment = JSON.stringify(
    support.find((resource) => resource.kind === "Deployment"),
  );
  expect(supportDeployment).toContain('"SUPPORT_TRACKER_ISSUES_TOKEN"');
  expect(JSON.stringify(support)).not.toContain("SUPPORT_GITHUB_");
});
