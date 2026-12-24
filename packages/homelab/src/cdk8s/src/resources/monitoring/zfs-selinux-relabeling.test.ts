import { beforeAll, describe, expect, it } from "vitest";
import { App } from "cdk8s";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { setupCharts } from "@shepherdjerred/homelab/cdk8s/src/setup-charts.ts";
import { zfsVolumeSelinuxLevels } from "@shepherdjerred/homelab/cdk8s/src/misc/selinux.ts";

const SecurityContextSchema = z.looseObject({
  seLinuxOptions: z
    .object({
      level: z.string(),
    })
    .optional(),
});

const DeploymentSchema = z.looseObject({
  kind: z.literal("Deployment"),
  metadata: z.object({
    name: z.string(),
  }),
  spec: z.looseObject({
    template: z.looseObject({
      spec: z.looseObject({
        securityContext: SecurityContextSchema.optional(),
      }),
    }),
  }),
});

type Deployment = z.infer<typeof DeploymentSchema>;

const expectedSelinuxLevels = new Map([
  ["scout-beta-scout-backend", zfsVolumeSelinuxLevels.scoutBeta],
  ["scout-prod-scout-backend", zfsVolumeSelinuxLevels.scoutProd],
]);

async function synthesizeDeployments() {
  const app = new App({ outdir: ".test-synth-zfs-selinux" });
  await setupCharts(app);

  const deployments = new Map<string, Deployment>();
  const documents = app
    .synthYaml()
    .split(/^---$/m)
    .map((document) => document.trim())
    .filter((document) => document.length > 0);

  for (const document of documents) {
    const parsed: unknown = parseYaml(document);
    const result = DeploymentSchema.safeParse(parsed);

    if (result.success) {
      deployments.set(result.data.metadata.name, result.data);
    }
  }

  return deployments;
}

describe("ZFS SELinux relabeling", () => {
  // Synthesizing every chart passes the 5 s test limit on a busy CI node, so
  // it belongs in a hook, which has a 60 s limit.
  let deployments: Map<string, Deployment>;
  beforeAll(async () => {
    deployments = await synthesizeDeployments();
  });

  it("keeps MCS category pairs unique", () => {
    const levels = Object.values(zfsVolumeSelinuxLevels);

    expect(new Set(levels).size).toBe(levels.length);
  });

  it("sets explicit SELinux labels on high-churn ZFS writers", () => {
    for (const [name, level] of expectedSelinuxLevels) {
      const deployment = deployments.get(name);

      if (deployment === undefined) {
        throw new Error(`Missing deployment ${name}`);
      }

      expect(
        deployment.spec.template.spec.securityContext?.seLinuxOptions?.level,
      ).toBe(level);
    }
  });
});
