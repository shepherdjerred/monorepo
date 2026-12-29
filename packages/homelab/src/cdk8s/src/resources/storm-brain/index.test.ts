import { expect, test } from "vitest";
import { App, Chart, Testing } from "cdk8s";
import { z } from "zod";
import { createStormBrainDeployment } from "./index.ts";

const DeploymentSchema = z.object({
  kind: z.literal("Deployment"),
  metadata: z.object({ name: z.string() }).loose(),
  spec: z.object({
    replicas: z.literal(1),
    strategy: z
      .object({ type: z.literal("RollingUpdate") })
      .loose()
      .optional(),
    template: z.object({
      spec: z
        .object({
          containers: z.array(
            z
              .object({
                name: z.string(),
                securityContext: z
                  .object({
                    allowPrivilegeEscalation: z.literal(false),
                    capabilities: z.object({
                      drop: z.tuple([z.literal("ALL")]),
                    }),
                    privileged: z.literal(false),
                    readOnlyRootFilesystem: z.literal(true),
                    runAsGroup: z.literal(1000),
                    runAsNonRoot: z.literal(true),
                    runAsUser: z.literal(1000),
                    seccompProfile: z.object({
                      type: z.literal("RuntimeDefault"),
                    }),
                  })
                  .loose(),
              })
              .loose(),
          ),
        })
        .loose(),
    }),
  }),
});

test("synthesizes stateless authenticated brain, Flags, and monitoring wiring", () => {
  const app = new App();
  const chart = new Chart(app, "test", {
    namespace: "storm-brain",
    disableResourceNameHashes: true,
  });
  createStormBrainDeployment(chart);
  const synthesized = Testing.synth(chart);
  const manifests = JSON.stringify(synthesized);

  expect(manifests).toContain("STORM_BRAIN_BEARER_TOKEN");
  expect(manifests).toContain("LLM_GATEWAY_API_KEY");
  expect(manifests).not.toContain('"OPENAI_API_KEY"');
  expect(manifests).toContain("flags.flags.svc.cluster.local:7361");
  expect(manifests).toContain("ServiceMonitor");
  expect(manifests).toContain('"readOnlyRootFilesystem":true');

  const deployment = synthesized
    .map((manifest) => DeploymentSchema.safeParse(manifest))
    .find((result) => result.success)?.data;
  if (deployment === undefined) {
    throw new Error("Missing Deployment/storm-brain manifest");
  }
  expect(deployment.spec.strategy?.type).not.toBe("Recreate");
  expect(
    synthesized.filter(
      (manifest) =>
        typeof manifest === "object" &&
        manifest !== null &&
        "kind" in manifest &&
        manifest.kind === "PersistentVolumeClaim",
    ),
  ).toEqual([]);
  expect(manifests).not.toContain("STORM_COMPANION_BUDGET_DB");
  expect(manifests).not.toContain("/data/companion-budget.db");
  expect(manifests).not.toContain("storm-brain-budget");
});
