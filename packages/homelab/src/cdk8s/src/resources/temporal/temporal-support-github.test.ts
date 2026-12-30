import { App } from "cdk8s";
import { expect, test } from "vitest";
import { z } from "zod";
import { createSupportChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/support/index.ts";
import {
  findTemporalResource,
  findTemporalWorkerContainer,
  synthesizeTemporalResources,
} from "@shepherdjerred/homelab/cdk8s/src/temporal-test-resources.ts";

test("GitHub Support uses separate ingress and reply credentials and permits both internal routes", () => {
  const resources = synthesizeTemporalResources(
    ".test-synth-temporal-support-github",
    true,
  );
  const gateway = findTemporalWorkerContainer(
    resources,
    "temporal-temporal-gateway",
  ).container;
  const delivery = findTemporalWorkerContainer(
    resources,
    "temporal-temporal-support-github-worker",
  ).container;
  const githubNames = (items: typeof gateway.env) =>
    items
      .map((entry) => entry.name)
      .filter((name) => name.startsWith("SUPPORT_GITHUB_"))
      .sort();
  expect(githubNames(gateway.env)).toEqual(["SUPPORT_GITHUB_INGEST_TOKEN"]);
  expect(githubNames(delivery.env)).toEqual([
    "SUPPORT_GITHUB_APP_ID",
    "SUPPORT_GITHUB_APP_INSTALLATION_ID",
    "SUPPORT_GITHUB_APP_PRIVATE_KEY",
    "SUPPORT_GITHUB_DELIVERY_TOKEN",
  ]);
  const gatewayPolicy = findTemporalResource(
    resources,
    "NetworkPolicy",
    "temporal-gateway-support-egress",
  );
  const deliveryPolicy = findTemporalResource(
    resources,
    "NetworkPolicy",
    "temporal-support-github-worker-netpol",
  );
  for (const policy of [gatewayPolicy, deliveryPolicy]) {
    expect(JSON.stringify(policy.spec)).toContain('"app":"support"');
    expect(JSON.stringify(policy.spec)).toContain('"port":7486');
  }
  const server = findTemporalResource(
    resources,
    "NetworkPolicy",
    "temporal-support-github-worker-server-ingress",
  );
  expect(JSON.stringify(server.spec)).toContain('"support-github-worker"');
  const support = z
    .array(z.looseObject({ kind: z.string() }))
    .parse(createSupportChart(new App(), true, true).toJson());
  const supportDeployment = JSON.stringify(
    support.find((resource) => resource.kind === "Deployment"),
  );
  expect(supportDeployment).toContain('"SUPPORT_GITHUB_INGEST_TOKEN"');
  expect(supportDeployment).toContain('"SUPPORT_GITHUB_DELIVERY_TOKEN"');
  expect(supportDeployment).not.toContain('"SUPPORT_GITHUB_APP_PRIVATE_KEY"');
});
