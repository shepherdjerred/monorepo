import { beforeEach, expect, test } from "vitest";
import { App } from "cdk8s";
import { z } from "zod";
import { createFinanceChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/finance/index.ts";
import { expectActivationMarkerOnly } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/prepared-chart-assertions.ts";
import { resetProbeRegistry } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/probe-registry.ts";

const Manifest = z.looseObject({
  kind: z.string(),
  metadata: z.looseObject({ name: z.string() }).optional(),
});

beforeEach(resetProbeRegistry);

test("a prepared service renders only its activation marker", () => {
  expectActivationMarkerOnly(createFinanceChart(new App(), false).toJson());
});

test("an activated UI preview renders finance web/Postgres/Ingress without finance-collector or Finances-Automation", () => {
  const manifests = z
    .array(Manifest)
    .parse(createFinanceChart(new App()).toJson());
  const kinds = manifests.map((manifest) => manifest.kind);
  expect(kinds).toEqual(
    expect.arrayContaining([
      "Namespace",
      "Deployment",
      "NetworkPolicy",
      "Service",
      "Ingress",
      "postgresql",
    ]),
  );

  // Web UI Deployment renders
  expect(
    manifests.find(
      (manifest) =>
        manifest.kind === "Deployment" && manifest.metadata?.name === "finance",
    ),
  ).toBeDefined();

  // Neither finance-collector nor Finances-Automation 1Password item renders
  expect(
    manifests.find(
      (manifest) =>
        manifest.kind === "Deployment" &&
        manifest.metadata?.name === "finance-collector",
    ),
  ).toBeUndefined();
  expect(
    manifests.find(
      (manifest) =>
        manifest.kind === "ServiceAccount" &&
        manifest.metadata?.name === "finance-collector",
    ),
  ).toBeUndefined();
  expect(
    manifests.filter((manifest) => manifest.kind === "OnePasswordItem"),
  ).toHaveLength(0);
});

test("an activated service with collector enabled renders its workload and isolated finance-collector", () => {
  const manifests = z
    .array(Manifest)
    .parse(createFinanceChart(new App(), true, true).toJson());
  const kinds = manifests.map((manifest) => manifest.kind);
  expect(kinds).toEqual(
    expect.arrayContaining([
      "Namespace",
      "Deployment",
      "NetworkPolicy",
      "Service",
      "Ingress",
      "ServiceAccount",
      "OnePasswordItem",
    ]),
  );

  // Dedicated finance-collector ServiceAccount with automountServiceAccountToken disabled
  const collectorSa = manifests.find(
    (manifest) =>
      manifest.kind === "ServiceAccount" &&
      manifest.metadata?.name === "finance-collector",
  );
  expect(collectorSa).toMatchObject({
    kind: "ServiceAccount",
    automountServiceAccountToken: false,
  });

  // Dedicated Finances-Automation 1Password item (and never Mailbox-Automation)
  const opItems = manifests.filter(
    (manifest) => manifest.kind === "OnePasswordItem",
  );
  expect(opItems).toHaveLength(1);
  expect(opItems[0]).toMatchObject({
    metadata: { name: "finance-collector-credentials" },
    spec: {
      itemPath: expect.stringContaining("/items/Finances-Automation"),
    },
  });

  // Isolated finance-collector Deployment
  const collectorDeployment = manifests.find(
    (manifest) =>
      manifest.kind === "Deployment" &&
      manifest.metadata?.name === "finance-collector",
  );
  expect(collectorDeployment).toMatchObject({
    kind: "Deployment",
    spec: {
      template: {
        spec: {
          serviceAccountName: "finance-collector",
          automountServiceAccountToken: false,
        },
      },
    },
  });

  // Strict ingress + egress NetworkPolicy for finance-collector
  const collectorNetpol = manifests.find(
    (manifest) =>
      manifest.kind === "NetworkPolicy" &&
      manifest.metadata?.name === "finance-collector-netpol",
  );
  expect(collectorNetpol).toMatchObject({
    kind: "NetworkPolicy",
    spec: {
      podSelector: { matchLabels: { app: "finance-collector" } },
      policyTypes: ["Ingress", "Egress"],
    },
  });
});
