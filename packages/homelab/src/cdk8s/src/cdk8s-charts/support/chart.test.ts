import { beforeEach, expect, test } from "vitest";
import { App } from "cdk8s";
import { z } from "zod";
import { createSupportChart } from "./index.ts";
import { resetProbeRegistry } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/probe-registry.ts";

const Manifest = z.looseObject({ kind: z.string() });

beforeEach(resetProbeRegistry);

test("a prepared service renders only its activation marker", () => {
  expect(createSupportChart(new App(), false).toJson()).toEqual([
    expect.objectContaining({ kind: "ConfigMap", data: { active: "false" } }),
  ]);
});

test("an activated service renders its workload", () => {
  const kinds = z
    .array(Manifest)
    .parse(createSupportChart(new App(), true).toJson())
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
