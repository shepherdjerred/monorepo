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

const Policy = z.looseObject({
  kind: z.literal("NetworkPolicy"),
  spec: z.looseObject({
    ingress: z
      .array(
        z.object({
          from: z.array(z.looseObject({})).optional(),
          ports: z
            .array(
              z.object({ port: z.number().optional() }).catchall(z.unknown()),
            )
            .optional(),
        }),
      )
      .optional(),
  }),
});

test("only the tailnet, probes and Temporal workers reach the console listener", () => {
  const rules = createAnalyticsChart(new App(), true)
    .toJson()
    .flatMap((manifest: unknown) => {
      const policy = Policy.safeParse(manifest);
      return policy.success ? (policy.data.spec.ingress ?? []) : [];
    });
  // A rule without ports, or with an unnumbered or ranged one, admits 7460 too.
  const reaches7460 = rules.filter(
    ({ ports }) =>
      ports === undefined ||
      ports.some((entry) => entry.port !== 7461 || "endPort" in entry),
  );
  const peers = reaches7460.map(({ from }) => from);
  expect(peers).toMatchInlineSnapshot(`
    [
      [
        {
          "podSelector": {
            "matchLabels": {
              "app": "analytics",
            },
          },
        },
      ],
      [
        {
          "namespaceSelector": {
            "matchLabels": {
              "kubernetes.io/metadata.name": "postgres-operator",
            },
          },
        },
      ],
      [
        {
          "podSelector": {
            "matchLabels": {
              "cluster-name": "analytics-postgresql",
            },
          },
        },
      ],
      [
        {
          "namespaceSelector": {
            "matchLabels": {
              "kubernetes.io/metadata.name": "prometheus",
            },
          },
          "podSelector": {
            "matchLabels": {
              "app.kubernetes.io/instance": "prometheus-kube-prometheus-prometheus",
              "app.kubernetes.io/name": "prometheus",
            },
          },
        },
      ],
      [
        {
          "namespaceSelector": {
            "matchLabels": {
              "kubernetes.io/metadata.name": "prometheus",
            },
          },
          "podSelector": {
            "matchLabels": {
              "app.kubernetes.io/instance": "prometheus-prometheus-blackbox-exporter",
              "app.kubernetes.io/name": "prometheus-blackbox-exporter",
            },
          },
        },
      ],
      [
        {
          "namespaceSelector": {
            "matchLabels": {
              "kubernetes.io/metadata.name": "tailscale",
            },
          },
        },
        {
          "namespaceSelector": {
            "matchLabels": {
              "kubernetes.io/metadata.name": "temporal",
            },
          },
          "podSelector": {
            "matchExpressions": [
              {
                "key": "component",
                "operator": "In",
                "values": [
                  "infra-worker",
                  "discord-archive-worker",
                ],
              },
            ],
          },
        },
      ],
    ]
  `);
});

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
