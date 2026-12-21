import { describe, expect, test } from "vitest";
import { z } from "zod";
import {
  ALERTMANAGER_GATEWAY_PORT,
  PROMETHEUS_GATEWAY_PORT,
} from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/observability/monitoring-auth-gateways.ts";
import {
  findTemporalResource,
  synthesizeTemporalResources,
  type TemporalResource,
} from "@shepherdjerred/homelab/cdk8s/src/temporal-test-resources.ts";
import { ContainerEnvSchema } from "@shepherdjerred/homelab/cdk8s/src/testing/container-env-schema.ts";
import { TALOS_API_PORT } from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { PROD_NODE_INTERNAL_IP } from "@shepherdjerred/homelab/cdk8s/src/misc/nodes.ts";

const InfraDeploymentSpecSchema = z.object({
  template: z.object({
    spec: z.object({
      containers: z.array(z.object({ env: ContainerEnvSchema })),
    }),
  }),
});

const OPS_SECRETS = ["OPS_INGEST_TOKEN"] as const;

function resources(): TemporalResource[] {
  return synthesizeTemporalResources(".test-synth-temporal-ops-snapshot");
}

function workerEnv(synthesized: readonly TemporalResource[], name: string) {
  const deployment = findTemporalResource(synthesized, "Deployment", name);
  const container = InfraDeploymentSpecSchema.parse(deployment.spec).template
    .spec.containers[0];
  if (container === undefined) {
    throw new Error(`Missing container in ${name}`);
  }
  return container.env;
}

describe("Temporal ops snapshot collector", () => {
  test("gives the infra worker its dashboard, upstream URLs, and required credentials", () => {
    const synthesized = resources();
    const env = workerEnv(synthesized, "temporal-temporal-infra-worker");
    const item = synthesized.find(
      (resource) =>
        resource.kind === "OnePasswordItem" &&
        JSON.stringify(resource.spec).includes("mjgnqqh37jxyzseqrddde2jgaq"),
    );
    if (item === undefined) {
      throw new Error("Missing Temporal worker 1Password item");
    }
    for (const key of OPS_SECRETS) {
      expect(env).toContainEqual({
        name: key,
        valueFrom: { secretKeyRef: { key, name: item.metadata.name } },
      });
    }
    expect(env).toContainEqual({
      name: "TRACKER_URL",
      value: "http://tracker.tracker.svc.cluster.local:7351",
    });
    expect(env.map((entry) => entry.name)).not.toContain("LINEAR_API_KEY");
    expect(env).toContainEqual({
      name: "TRACKER_PUBLIC_URL",
      value: "https://tracker.tailnet-1a49.ts.net",
    });
    expect(env).toContainEqual({
      name: "ANALYTICS_URL",
      value: "http://analytics.analytics.svc.cluster.local:7460",
    });
    const analyticsAuthItem = synthesized.find(
      (resource) =>
        resource.kind === "OnePasswordItem" &&
        JSON.stringify(resource.spec).includes("analytics-internal-auth"),
    );
    if (analyticsAuthItem === undefined) {
      throw new Error("Missing Temporal analytics auth 1Password item");
    }
    expect(analyticsAuthItem.metadata.name).toBe("analytics-internal-auth");
    expect(env).toContainEqual({
      name: "ANALYTICS_INTERNAL_TOKEN",
      valueFrom: {
        secretKeyRef: {
          key: "ANALYTICS_INTERNAL_TOKEN",
          name: "analytics-internal-auth",
        },
      },
    });
    expect(env).toContainEqual({
      name: "STORM_DISCORD_BOT_TOKEN",
      valueFrom: {
        secretKeyRef: {
          key: "DISCORD_BOT_TOKEN",
          name: "storm-discord-bot",
        },
      },
    });
    expect(env).toContainEqual({
      name: "OPS_DASHBOARD_URL",
      value:
        "http://alert-dashboard-alert-dashboard-service.alert-dashboard:7341",
    });
    expect(env).toContainEqual({
      name: "ALERTMANAGER_URL",
      value: "http://prometheus-kube-prometheus-alertmanager.prometheus:9093",
    });
    expect(env).toContainEqual({
      name: "GOLINK_URL",
      value: "http://golink.golink.svc.cluster.local:7352",
    });
    expect(env).toContainEqual({
      name: "EXPERIMENTS_INTERNAL_URL",
      value: "http://experiments.experiments.svc.cluster.local:7408",
    });
    expect(env.map((entry) => entry.name)).not.toContain(
      "EXPERIMENTS_HUB_TOKEN",
    );
    expect(env).toContainEqual({
      name: "LOKI_URL",
      value: "http://loki.loki.svc.cluster.local:3100",
    });
    expect(env).toContainEqual({
      name: "TEMPO_URL",
      value: "http://tempo.tempo.svc.cluster.local:3200",
    });
  });

  test("keeps the ops credentials off every other worker", () => {
    const synthesized = resources();
    for (const name of [
      "temporal-temporal-repo-worker",
      "temporal-temporal-scout-worker",
      "temporal-temporal-billing-worker",
    ]) {
      const names = workerEnv(synthesized, name).map((entry) => entry.name);
      for (const key of OPS_SECRETS) {
        expect(names).not.toContain(key);
      }
      expect(names).not.toContain("EXPERIMENTS_INTERNAL_URL");
      expect(names).not.toContain("ANALYTICS_URL");
      expect(names).not.toContain("ANALYTICS_INTERNAL_TOKEN");
      expect(names).not.toContain("STORM_DISCORD_BOT_TOKEN");
    }
  });

  test("lets the infra worker reach its Ops Snapshot sources and Talos", () => {
    const policy = findTemporalResource(
      resources(),
      "NetworkPolicy",
      "temporal-infra-api-netpol",
    );
    const egress = z
      .object({
        egress: z.array(
          z.object({
            to: z
              .array(
                z.object({
                  namespaceSelector: z
                    .object({
                      matchLabels: z.record(z.string(), z.string()),
                    })
                    .optional(),
                  ipBlock: z.object({ cidr: z.string() }).optional(),
                }),
              )
              .optional(),
            ports: z.array(
              z.object({ port: z.union([z.number(), z.string()]) }),
            ),
          }),
        ),
      })
      .parse(policy.spec).egress;
    const byPort = new Map<number | string | undefined, Set<string>>();
    for (const rule of egress) {
      const port = rule.ports[0]?.port;
      const set = byPort.get(port) ?? new Set<string>();
      byPort.set(port, set);
      const peer = rule.to?.[0];
      const target =
        peer?.namespaceSelector?.matchLabels["kubernetes.io/metadata.name"] ??
        peer?.ipBlock?.cidr;
      if (target !== undefined) set.add(target);
    }
    const expectPortTarget = (port: number | string, target: string) => {
      expect(byPort.get(port)?.has(target)).toBe(true);
    };
    // Alertmanager and Prometheus by their gateway pod ports, not Services'.
    expectPortTarget(ALERTMANAGER_GATEWAY_PORT, "prometheus");
    expectPortTarget(PROMETHEUS_GATEWAY_PORT, "prometheus");
    expect(byPort.has(9090)).toBe(false);
    expect(byPort.has(9093)).toBe(false);
    expectPortTarget(3100, "loki");
    expectPortTarget(3200, "tempo");
    expectPortTarget(7351, "tracker");
    expectPortTarget(7460, "analytics");
    expectPortTarget(7460, "agents");
    expectPortTarget(7352, "golink");
    expectPortTarget(7408, "experiments");
    expectPortTarget("grafana", "prometheus");
    // talosctl dials only the node endpoint its talosconfig names.
    expectPortTarget(TALOS_API_PORT, `${PROD_NODE_INTERNAL_IP}/32`);
    // Kubernetes API and the dashboard ingest stay reachable.
    expect(byPort.has(6443)).toBe(true);
    expect(byPort.has(7341)).toBe(true);
  });

  test("lets the Discord Archive worker reach only Analytics' internal ingest", () => {
    const policy = findTemporalResource(
      resources(),
      "NetworkPolicy",
      "temporal-discord-archive-analytics-netpol",
    );
    expect(policy.spec).toMatchObject({
      podSelector: { matchLabels: { component: "discord-archive-worker" } },
      policyTypes: ["Egress"],
      egress: [
        {
          to: [
            {
              namespaceSelector: {
                matchLabels: { "kubernetes.io/metadata.name": "analytics" },
              },
            },
          ],
          ports: [{ port: 7460, protocol: "TCP" }],
        },
      ],
    });
  });
});

describe("Temporal Pinterest Ads Analytics sync", () => {
  const PINTEREST_KEYS = [
    "PINTEREST_CLIENT_ID",
    "PINTEREST_CLIENT_SECRET",
    "PINTEREST_REFRESH_TOKEN",
  ] as const;

  test("mounts pinterest-ads-api onto only temporal-infra-worker", () => {
    const synthesized = resources();
    const item = synthesized.find(
      (resource) =>
        resource.kind === "OnePasswordItem" &&
        JSON.stringify(resource.spec).includes("pinterest-ads-api"),
    );
    if (item === undefined) {
      throw new Error("Missing Temporal Pinterest Ads 1Password item");
    }
    expect(item.metadata.name).toBe("temporal-pinterest-ads");

    const infraEnv = workerEnv(synthesized, "temporal-temporal-infra-worker");
    for (const key of PINTEREST_KEYS) {
      expect(infraEnv).toContainEqual({
        name: key,
        valueFrom: {
          secretKeyRef: {
            key,
            name: "temporal-pinterest-ads",
          },
        },
      });
    }

    for (const name of [
      "temporal-temporal-repo-worker",
      "temporal-temporal-scout-worker",
      "temporal-temporal-billing-worker",
    ]) {
      const names = workerEnv(synthesized, name).map((entry) => entry.name);
      for (const key of PINTEREST_KEYS) {
        expect(names).not.toContain(key);
      }
    }
  });
});
