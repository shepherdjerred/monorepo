import { expectErrorsEgress } from "@shepherdjerred/homelab/cdk8s/src/testing/errors-egress-assertion.ts";
import { beforeEach, expect, test } from "vitest";
import { App } from "cdk8s";
import { z } from "zod";
import {
  createChartsBootstrapChart,
  createChartsChart,
} from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/charts.ts";
import { resetProbeRegistry } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/probe-registry.ts";

const Manifest = z.looseObject({
  kind: z.string(),
  metadata: z.looseObject({ name: z.string() }),
});

beforeEach(resetProbeRegistry);

test("a prepared charts service renders only its activation marker", () => {
  const resources = createChartsChart(new App(), false).toJson();
  expect(resources).toHaveLength(1);
  expect(resources[0]).toMatchObject({
    kind: "ConfigMap",
    data: { active: "false" },
  });
});

test("an activated charts service renders its persistent workload via charts-bootstrap with preserved charts identities", () => {
  const legacyManifests: unknown[] = createChartsChart(
    new App(),
    true,
  ).toJson();
  resetProbeRegistry();
  const bootstrapManifests: unknown[] = createChartsBootstrapChart(
    new App(),
    true,
  ).toJson();

  expect(bootstrapManifests).toEqual(legacyManifests);

  const parsed = z.array(Manifest).parse(bootstrapManifests);
  expect(
    parsed.map((manifest) => `${manifest.kind}/${manifest.metadata.name}`),
  ).toEqual([
    "Namespace/charts",
    "Deployment/charts",
    "OnePasswordItem/charts-basic-auth",
    "PersistentVolumeClaim/charts-data",
    "Service/charts",
    "ServiceMonitor/charts-service-monitor",
    "Ingress/charts-charts-ingress-ingress",
    "NetworkPolicy/charts-app-netpol",
  ]);
  expect(
    parsed.find((manifest) => manifest.kind === "Deployment"),
  ).toMatchObject({
    spec: {
      selector: {
        matchLabels: { "cdk8s.io/metadata.addr": "charts-c88103a9" },
      },
      // Zero-downtime rollouts: the old pod serves until the new one is Ready.
      strategy: {
        type: "RollingUpdate",
        rollingUpdate: { maxSurge: 1, maxUnavailable: 0 },
      },
    },
  });
  const server = z
    .looseObject({
      spec: z.looseObject({
        template: z.looseObject({
          spec: z.looseObject({
            containers: z.array(
              z.looseObject({
                env: z.array(
                  z.looseObject({
                    name: z.string(),
                    value: z.string().optional(),
                  }),
                ),
              }),
            ),
          }),
        }),
      }),
    })
    .parse(parsed.find((manifest) => manifest.kind === "Deployment")).spec
    .template.spec.containers[0];
  const env = Object.fromEntries(
    (server?.env ?? []).map(({ name, value }) => [name, value]),
  );
  // The usable bytes of the live 8 GiB claim (kubelet_volume_stats_capacity_bytes).
  expect(Number(env["CHARTS_QUOTA_BYTES"])).toBeLessThan(8_547_074_048);
  expect(env).toMatchObject({
    CHARTS_QUOTA_BYTES: "8053063680",
    FEATURE_FLAGS_MODE: "flags",
    FLAGS_DEPLOYMENT: "charts/prod",
  });
  expect(
    parsed.find((manifest) => manifest.kind === "NetworkPolicy"),
  ).toMatchObject({
    spec: {
      egress: expect.arrayContaining([
        {
          to: [
            {
              namespaceSelector: {
                matchLabels: { "kubernetes.io/metadata.name": "flags" },
              },
            },
          ],
          ports: [{ port: 7361, protocol: "TCP" }],
        },
      ]),
    },
  });
  expectErrorsEgress(
    bootstrapManifests.find(
      (manifest) => Manifest.parse(manifest).kind === "NetworkPolicy",
    ),
  );
  expect(createChartsChart(new App()).toJson()).toHaveLength(1);
});
