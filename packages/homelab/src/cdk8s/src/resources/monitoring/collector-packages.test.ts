import { describe, expect, test } from "vitest";
import { App, Chart } from "cdk8s";
import { z } from "zod";
import { firstPartyImageRecipe } from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import { createHostCollectorNetworkPolicies } from "./host-collector-network-policy.ts";
import { createNvmeMetricsMonitoring } from "./nvme-metrics.ts";
import { createSmartctlMonitoring } from "./smartctl.ts";
import { createZfsSnapshotsMonitoring } from "./zfs-snapshots.ts";
import { createZfsZpoolMonitoring } from "./zfs-zpool.ts";

const DaemonSetSchema = z.looseObject({
  kind: z.literal("DaemonSet"),
  spec: z.looseObject({
    template: z.looseObject({
      spec: z.looseObject({
        containers: z
          .array(
            z.looseObject({
              image: z.string(),
              args: z.array(z.string()),
              resources: z
                .object({
                  requests: z.record(z.string(), z.string()).optional(),
                  limits: z.record(z.string(), z.string()).optional(),
                })
                .optional(),
              securityContext: z.looseObject({
                readOnlyRootFilesystem: z.boolean().optional(),
              }),
            }),
          )
          .length(1),
      }),
    }),
  }),
});

const NetworkPolicySchema = z.looseObject({
  kind: z.literal("NetworkPolicy"),
  spec: z.looseObject({
    egress: z.array(
      z.looseObject({
        ports: z.array(
          z.looseObject({
            port: z.number(),
            protocol: z.string(),
          }),
        ),
      }),
    ),
  }),
});

const collectors = [
  ["smartctl", createSmartctlMonitoring],
  ["nvme-metrics", createNvmeMetricsMonitoring],
  ["zfs-snapshots", createZfsSnapshotsMonitoring],
  ["zfs-zpool", createZfsZpoolMonitoring],
] as const;

function installLines(script: string, command: "apk add" | "pip install") {
  return script
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith(`${command} `));
}

async function renderContainer(create: (chart: Chart) => Promise<unknown>) {
  const chart = new Chart(new App(), "test");
  await create(chart);
  const daemonSets = chart
    .toJson()
    .filter((manifest: { kind: string }) => manifest.kind === "DaemonSet")
    .map((manifest: unknown) => DaemonSetSchema.parse(manifest));
  expect(daemonSets).toHaveLength(1);
  const container = daemonSets[0]?.spec.template.spec.containers[0];
  if (container === undefined) {
    throw new Error("collector rendered no container");
  }
  return {
    image: container.image,
    script: container.args.join("\n"),
    resources: container.resources,
    readOnlyRootFilesystem: container.securityContext.readOnlyRootFilesystem,
  };
}

describe("collector pod-start installs", () => {
  test.each(collectors)(
    "%s uses the pre-baked first-party host-collectors image",
    async (_name, create) => {
      const { image } = await renderContainer(create);
      expect(image).toBe(firstPartyImageRecipe("host-collectors"));
    },
  );

  test.each(collectors)(
    "%s runs zero apk add or pip install commands at pod start",
    async (_name, create) => {
      const { script } = await renderContainer(create);
      expect(installLines(script, "apk add")).toEqual([]);
      expect(installLines(script, "pip install")).toEqual([]);
    },
  );

  test.each(collectors)(
    "%s enforces readOnlyRootFilesystem: true",
    async (_name, create) => {
      const { readOnlyRootFilesystem } = await renderContainer(create);
      expect(readOnlyRootFilesystem).toBe(true);
    },
  );

  test.each(collectors)(
    "%s requests 50m CPU / 64Mi memory and bounds memory without an artificial CPU limit",
    async (_name, create) => {
      const { resources } = await renderContainer(create);
      expect(resources).toEqual({
        requests: { cpu: "50m", memory: "64Mi" },
        limits: { memory: "256Mi" },
      });
    },
  );

  test("host collector NetworkPolicies allow only cluster DNS egress", async () => {
    const chart = new Chart(new App(), "test-netpol");
    const { smartctlDaemonSet } = await createSmartctlMonitoring(chart);
    createHostCollectorNetworkPolicies(chart, [smartctlDaemonSet]);
    const policies = chart
      .toJson()
      .filter((manifest: { kind: string }) => manifest.kind === "NetworkPolicy")
      .map((manifest: unknown) => NetworkPolicySchema.parse(manifest));
    expect(policies).toHaveLength(1);
    expect(policies[0]?.spec.egress).toHaveLength(1);
    expect(policies[0]?.spec.egress[0]?.ports).toEqual([
      { port: 53, protocol: "UDP" },
      { port: 53, protocol: "TCP" },
    ]);
  });
});
