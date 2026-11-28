import { beforeEach, expect, test } from "vitest";
import { App } from "cdk8s";
import { z } from "zod";
import { createExperimentsChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/experiments.ts";
import { resetProbeRegistry } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/probe-registry.ts";

const Manifest = z.looseObject({ kind: z.string() });

beforeEach(resetProbeRegistry);

test("the prepared Experiments chart publishes only its namespaced activation marker", () => {
  expect(createExperimentsChart(new App(), false).toJson()).toEqual([
    expect.objectContaining({
      kind: "ConfigMap",
      metadata: { name: "experiments-activation", namespace: "experiments" },
      data: { active: "false" },
    }),
  ]);
});

test("Experiments prod renders its database and private browser ingress", () => {
  const manifests = z
    .array(Manifest)
    .parse(createExperimentsChart(new App()).toJson());
  expect(manifests.map((manifest) => manifest.kind)).toEqual(
    expect.arrayContaining([
      "Namespace",
      "postgresql",
      "OnePasswordItem",
      "Deployment",
      "NetworkPolicy",
      "Service",
      "Ingress",
    ]),
  );
  const ingress = manifests.find((manifest) => manifest.kind === "Ingress");
  expect(ingress).toMatchObject({
    spec: {
      ingressClassName: "tailscale",
      tls: [{ hosts: ["experiments"] }],
    },
  });
});
