import { beforeEach, expect, test } from "vitest";
import { App } from "cdk8s";
import { z } from "zod";
import { createTestEngineChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/test-engine.ts";
import { resetProbeRegistry } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/probe-registry.ts";

const Manifest = z.looseObject({ kind: z.string() });

beforeEach(resetProbeRegistry);

test("inactive test-engine chart emits only the prepared ConfigMap marker", () => {
  const rendered = createTestEngineChart(new App(), false).toJson();
  expect(rendered).toEqual([
    expect.objectContaining({
      kind: "ConfigMap",
      data: { active: "false" },
    }),
  ]);
});

test("an activated service renders its workload", () => {
  const kinds = z
    .array(Manifest)
    .parse(createTestEngineChart(new App(), true).toJson())
    .map((manifest) => manifest.kind);
  expect(kinds).toEqual(
    expect.arrayContaining([
      "Namespace",
      "Deployment",
      "NetworkPolicy",
      "Service",
      "Ingress",
    ]),
  );
});
