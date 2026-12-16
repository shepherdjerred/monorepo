import { beforeEach, expect, test } from "vitest";
import { App } from "cdk8s";
import { z } from "zod";
import { createStormAccountChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/storm-account.ts";
import {
  blackboxExporterPeer,
  prometheusServerPeer,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { resetProbeRegistry } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/probe-registry.ts";

const Manifest = z.looseObject({ kind: z.string() });

beforeEach(resetProbeRegistry);

test("a prepared service renders only its activation marker", () => {
  const resources = createStormAccountChart(new App(), false).toJson();
  expect(resources).toHaveLength(1);
  expect(resources[0]).toMatchObject({
    kind: "ConfigMap",
    data: { active: "false" },
  });
});

test("an activated service renders its workload", () => {
  const resources = createStormAccountChart(new App(), true).toJson();
  const kinds = z
    .array(Manifest)
    .parse(resources)
    .map((manifest) => manifest.kind);
  expect(kinds).toEqual(
    expect.arrayContaining([
      "Namespace",
      "Deployment",
      "NetworkPolicy",
      "Service",
      "Ingress",
      "PersistentVolumeClaim",
    ]),
  );
  expect(resources).toContainEqual(
    expect.objectContaining({
      kind: "Deployment",
      spec: expect.objectContaining({
        template: expect.objectContaining({
          spec: expect.objectContaining({
            containers: [
              expect.objectContaining({
                env: expect.arrayContaining([
                  { name: "STORM_ACCOUNT_METRICS_PORT", value: "9464" },
                ]),
                ports: expect.arrayContaining([
                  expect.objectContaining({
                    name: "http",
                    containerPort: 7424,
                  }),
                  expect.objectContaining({
                    name: "metrics",
                    containerPort: 9464,
                  }),
                  expect.objectContaining({
                    name: "internal",
                    containerPort: 7425,
                  }),
                ]),
              }),
            ],
          }),
        }),
      }),
    }),
  );
  expect(resources).toContainEqual(
    expect.objectContaining({
      kind: "Service",
      metadata: expect.objectContaining({ name: "storm-account" }),
      spec: expect.objectContaining({
        ports: expect.arrayContaining([
          expect.objectContaining({ name: "http", port: 7424 }),
          expect.objectContaining({ name: "metrics", port: 9464 }),
        ]),
      }),
    }),
  );
  expect(resources).toContainEqual(
    expect.objectContaining({
      kind: "ServiceMonitor",
      spec: expect.objectContaining({
        endpoints: [
          expect.objectContaining({ port: "metrics", path: "/metrics" }),
        ],
      }),
    }),
  );
  expect(resources).toContainEqual(
    expect.objectContaining({
      kind: "Service",
      metadata: expect.objectContaining({ name: "storm-account-internal" }),
      spec: expect.objectContaining({
        ports: [expect.objectContaining({ name: "internal", port: 7425 })],
      }),
    }),
  );
  expect(resources).toContainEqual(
    expect.objectContaining({
      kind: "NetworkPolicy",
      spec: expect.objectContaining({
        ingress: expect.arrayContaining([
          {
            from: [prometheusServerPeer()],
            ports: [
              { port: 7424, protocol: "TCP" },
              { port: 9464, protocol: "TCP" },
            ],
          },
          {
            from: [blackboxExporterPeer()],
            ports: [{ port: 7424, protocol: "TCP" }],
          },
          {
            from: [
              {
                namespaceSelector: {
                  matchLabels: {
                    "kubernetes.io/metadata.name": "minecraft-tsmc",
                  },
                },
                podSelector: {
                  matchLabels: {
                    "app.kubernetes.io/instance": "minecraft-tsmc",
                    "app.kubernetes.io/name": "minecraft",
                  },
                },
              },
            ],
            ports: [{ port: 7425, protocol: "TCP" }],
          },
        ]),
      }),
    }),
  );
});
