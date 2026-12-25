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

test("an activated service renders its workload with a valid Postgres database name", () => {
  const rendered = z
    .array(Manifest)
    .parse(createTestEngineChart(new App(), true).toJson());
  const kinds = rendered.map((manifest) => manifest.kind);
  expect(kinds).toEqual(
    expect.arrayContaining([
      "Namespace",
      "postgresql",
      "Deployment",
      "NetworkPolicy",
      "Service",
      "Ingress",
    ]),
  );
  const pg = rendered.find((manifest) => manifest.kind === "postgresql");
  expect(JSON.stringify(pg)).toContain('"test_engine_db":"test-engine"');
  expect(JSON.stringify(pg)).not.toContain("test-engine_db");
  expect(pg).toMatchObject({
    spec: {
      postgresql: {
        parameters: {
          shared_buffers: "512MB",
          effective_cache_size: "1536MB",
          wal_compression: "lz4",
        },
      },
      resources: {
        requests: { memory: "768Mi" },
        limits: { cpu: "1000m", memory: "1536Mi" },
      },
      volume: { size: "96Gi", storageClass: "zfs-ssd-lz4" },
    },
  });
  const deployment = rendered.find(
    (manifest) => manifest.kind === "Deployment",
  );
  expect(JSON.stringify(deployment)).toContain(
    "test-engine-postgresql:5432/test_engine_db",
  );
  // A release must not interrupt uploads, which CI doesn't retry.
  expect(deployment).toMatchObject({
    spec: {
      strategy: {
        type: "RollingUpdate",
        rollingUpdate: { maxSurge: 1, maxUnavailable: 0 },
      },
      template: { spec: { terminationGracePeriodSeconds: 75 } },
    },
  });
  // Readiness checks the database; liveness and startup never do.
  expect(deployment).toMatchObject({
    spec: {
      template: {
        spec: {
          containers: [
            {
              readinessProbe: { httpGet: { path: "/readyz" } },
              livenessProbe: { httpGet: { path: "/healthz" } },
              startupProbe: { httpGet: { path: "/healthz" } },
            },
          ],
        },
      },
    },
  });
  const appNetpol = rendered.find(
    (manifest) =>
      manifest.kind === "NetworkPolicy" &&
      JSON.stringify(manifest).includes("test-engine-app-netpol"),
  );
  expect(JSON.stringify(appNetpol)).toContain('"component":"scout-worker"');
});
