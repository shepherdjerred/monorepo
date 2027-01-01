import { expectErrorsEgress } from "@shepherdjerred/homelab/cdk8s/src/testing/errors-egress-assertion.ts";
import { beforeEach, expect, test } from "vitest";
import { App } from "cdk8s";
import { z } from "zod";
import { createCiCacheChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/ci-cache.ts";
import { resetProbeRegistry } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/probe-registry.ts";

const Manifest = z.looseObject({ kind: z.string() });

beforeEach(resetProbeRegistry);

test("an activated ci-cache service renders its liskov-scheduled workload", () => {
  const manifests = createCiCacheChart(new App()).toJson();
  const kinds = z
    .array(Manifest)
    .parse(manifests)
    .map((manifest) => manifest.kind);
  expect(kinds).toEqual(
    expect.arrayContaining([
      "Namespace",
      "Deployment",
      "PersistentVolumeClaim",
      "NetworkPolicy",
      "Service",
      "Ingress",
    ]),
  );
  const deploymentText = JSON.stringify(
    manifests.find((manifest) => manifest.kind === "Deployment"),
  );
  expect(deploymentText).toContain("liskov");
  expectErrorsEgress(
    manifests.find((manifest) => manifest.kind === "NetworkPolicy"),
  );
});
