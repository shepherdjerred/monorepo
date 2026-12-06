import { beforeEach, expect, test } from "vitest";
import { App } from "cdk8s";
import { z } from "zod";
import { createAnalyticsChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/analytics.ts";
import { resetProbeRegistry } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/probe-registry.ts";

const Manifest = z.looseObject({
  kind: z.string(),
  metadata: z.looseObject({ name: z.string().optional() }).optional(),
});

beforeEach(resetProbeRegistry);

test("a prepared service renders only its activation marker", () => {
  const resources = createAnalyticsChart(new App(), false).toJson();
  expect(resources).toHaveLength(1);
  expect(resources[0]).toMatchObject({
    kind: "ConfigMap",
    data: { active: "false" },
  });
});

test("an activated service renders its dual-listener workload and PostgreSQL cluster", () => {
  const manifests = z
    .array(Manifest)
    .parse(createAnalyticsChart(new App(), true).toJson());
  const kinds = manifests.map((manifest) => manifest.kind);
  expect(kinds).toEqual(
    expect.arrayContaining([
      "Namespace",
      "postgresql",
      "Deployment",
      "NetworkPolicy",
      "Service",
      "Ingress",
      "OnePasswordItem",
      "TunnelBinding",
    ]),
  );
  const serviceNames = manifests
    .filter((manifest) => manifest.kind === "Service")
    .map((manifest) => manifest.metadata?.name);
  expect(serviceNames).toEqual(
    expect.arrayContaining(["analytics", "analytics-ingest"]),
  );
  const postgres = manifests.find((manifest) => manifest.kind === "postgresql");
  expect(postgres).toMatchObject({
    spec: {
      users: {
        analytics: expect.arrayContaining(["createdb", "createrole"]),
      },
    },
  });
});
