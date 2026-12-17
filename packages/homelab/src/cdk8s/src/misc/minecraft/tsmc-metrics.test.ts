import { Testing } from "cdk8s";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import { createMinecraftProxyTrust } from "./proxy-trust.ts";
import { createMinecraftTsmcMetrics } from "./tsmc-metrics.ts";

const Manifest = z
  .object({
    kind: z.string(),
    metadata: z.object({ name: z.string(), namespace: z.string() }).loose(),
    spec: z.record(z.string(), z.unknown()),
  })
  .loose();

function synth() {
  const chart = Testing.chart();
  createMinecraftTsmcMetrics(chart);
  createMinecraftProxyTrust(chart, "minecraft-tsmc", 25_565);
  return z.array(Manifest).parse(Testing.synth(chart));
}

describe("minecraft-tsmc metrics scrape", () => {
  test("scrapes the chart Service's metrics port every 30s", () => {
    const monitor = synth().find(({ kind }) => kind === "ServiceMonitor");
    expect(monitor?.metadata).toMatchObject({
      name: "minecraft-tsmc-service-monitor",
      namespace: "minecraft-tsmc",
      labels: { release: "prometheus" },
    });
    expect(monitor?.spec).toEqual({
      endpoints: [{ port: "metrics", interval: "30s", path: "/metrics" }],
      selector: { matchLabels: { app: "minecraft-tsmc" } },
    });
  });

  test("admits only the Prometheus server, only to TCP 9225 on the game pod", () => {
    const policy = synth().find(
      ({ metadata }) => metadata.name === "minecraft-tsmc-metrics",
    );
    expect(policy?.spec).toEqual({
      podSelector: {
        matchLabels: {
          "app.kubernetes.io/instance": "minecraft-tsmc",
          "app.kubernetes.io/name": "minecraft",
        },
      },
      policyTypes: ["Ingress"],
      ingress: [
        {
          from: [
            {
              namespaceSelector: {
                matchLabels: { "kubernetes.io/metadata.name": "prometheus" },
              },
              podSelector: {
                matchLabels: {
                  "app.kubernetes.io/name": "prometheus",
                  "app.kubernetes.io/instance":
                    "prometheus-kube-prometheus-prometheus",
                },
              },
            },
          ],
          ports: [{ port: 9225, protocol: "TCP" }],
        },
      ],
    });
  });

  test("leaves the shared proxy-trust policy without the metrics port", () => {
    const trust = synth().find(
      ({ metadata }) => metadata.name === "minecraft-tsmc-proxy-trust",
    );
    expect(JSON.stringify(trust?.spec)).not.toContain("9225");
  });
});
