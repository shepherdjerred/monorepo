import { describe, expect, test } from "vitest";
import { App, Chart, Testing } from "cdk8s";
import { z } from "zod";
import { createMinecraftProxyTrust } from "./proxy-trust.ts";

const IngressRuleSchema = z.object({
  from: z.array(z.record(z.string(), z.unknown())).optional(),
  ports: z.array(z.object({ protocol: z.string(), port: z.number() })),
});

const NetworkPolicySchema = z.object({
  apiVersion: z.literal("networking.k8s.io/v1"),
  kind: z.literal("NetworkPolicy"),
  metadata: z.object({ name: z.string(), namespace: z.string() }),
  spec: z.object({
    ingress: z.array(IngressRuleSchema),
  }),
});

describe("Minecraft proxy trust", () => {
  test("gives each root-managed policy a release-unique identity", () => {
    const app = new App();
    const chart = new Chart(app, "test", {
      disableResourceNameHashes: true,
    });
    const namespaces = ["minecraft-tsmc", "minecraft-staging"];
    for (const namespace of namespaces) {
      createMinecraftProxyTrust(chart, namespace, 25_565);
    }

    const policies = Testing.synth(chart).map((manifest) =>
      NetworkPolicySchema.parse(manifest),
    );

    expect(
      policies.map(({ metadata }) => [metadata.namespace, metadata.name]),
    ).toEqual(
      namespaces.map((namespace) => [namespace, `${namespace}-proxy-trust`]),
    );
    expect(
      new Set(
        policies.map(
          ({ apiVersion, kind, metadata }) =>
            `${apiVersion}/${kind}/${metadata.name}`,
        ),
      ).size,
    ).toBe(policies.length);
  });

  test("permits internet UDP 24454 while keeping TCP 25565 restricted to mc-router", () => {
    const app = new App();
    const chart = new Chart(app, "test", {
      disableResourceNameHashes: true,
    });
    createMinecraftProxyTrust(chart, "minecraft-tsmc", 25_565);

    const [policy] = z.tuple([NetworkPolicySchema]).parse(Testing.synth(chart));
    const voiceRule = policy.spec.ingress.find((rule) =>
      rule.ports.some(
        (port) => port.protocol === "UDP" && port.port === 24_454,
      ),
    );
    expect(voiceRule).toEqual({
      ports: [{ protocol: "UDP", port: 24_454 }],
    });

    const javaRules = policy.spec.ingress.filter((rule) =>
      rule.ports.some(
        (port) => port.protocol === "TCP" && port.port === 25_565,
      ),
    );
    expect(javaRules).toEqual([
      {
        from: [
          {
            namespaceSelector: {
              matchLabels: { "kubernetes.io/metadata.name": "mc-router" },
            },
            podSelector: {
              matchLabels: { "app.kubernetes.io/name": "mc-router" },
            },
          },
        ],
        ports: [{ protocol: "TCP", port: 25_565 }],
      },
    ]);
  });
});
