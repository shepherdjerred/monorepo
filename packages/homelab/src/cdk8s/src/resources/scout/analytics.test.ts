import { describe, expect, test } from "vitest";
import { App, Chart, Testing } from "cdk8s";
import { z } from "zod";
import analyticsRegistryJson from "@shepherdjerred/monorepo/config/analytics-sites.json" with { type: "json" };
import { createScoutDeployment } from "@shepherdjerred/homelab/cdk8s/src/resources/scout/index.ts";

const RegistrySchema = z.object({
  projectToken: z.string(),
  internalIngestUrl: z.string(),
  sites: z.array(z.object({ key: z.string(), hostname: z.string() })),
});

const DeploymentSchema = z.object({
  kind: z.literal("Deployment"),
  spec: z.object({
    template: z.object({
      spec: z.object({
        containers: z.array(
          z.object({
            env: z.array(
              z.object({ name: z.string(), value: z.string().optional() }),
            ),
            volumeMounts: z.array(z.unknown()),
          }),
        ),
        volumes: z.array(z.unknown()),
      }),
    }),
  }),
});

describe("Scout analytics deployment configuration", () => {
  test.each(["beta", "prod"] as const)(
    "synthesizes registry values for %s",
    (stage) => {
      const app = new App();
      const chart = new Chart(app, `scout-${stage}`, {
        namespace: `scout-${stage}`,
        disableResourceNameHashes: true,
      });
      createScoutDeployment(chart, stage);
      const manifests = z.array(z.unknown()).parse(Testing.synth(chart));
      const deployments = manifests
        .filter(
          (manifest) =>
            z.object({ kind: z.literal("Deployment") }).safeParse(manifest)
              .success,
        )
        .map((manifest) => DeploymentSchema.parse(manifest));
      const [deployment] = deployments;
      const env = new Map(
        deployment?.spec.template.spec.containers[0]?.env.map((entry) => [
          entry.name,
          entry.value,
        ]),
      );
      const registry = RegistrySchema.parse(analyticsRegistryJson);
      const site = registry.sites.find(
        (candidate) => candidate.key === `scout-${stage}`,
      );

      expect(site).toBeDefined();
      expect(env.get("ANALYTICS_WRITE_TOKEN")).toBe(registry.projectToken);
      expect(env.get("ANALYTICS_INGEST_URL")).toBe(registry.internalIngestUrl);
      expect(env.get("ANALYTICS_SITE_KEY")).toBe(site?.key);
      expect(env.get("ANALYTICS_SITE_HOSTNAME")).toBe(site?.hostname);
      expect(deployments).toHaveLength(3);
      for (const {
        spec: {
          template: { spec },
        },
      } of deployments) {
        const [container] = spec.containers;
        expect(container?.env).toContainEqual({
          name: "DATABASE_URL",
          value: `postgresql://$(DB_USER):$(DB_PASSWORD)@scout-${stage}-postgresql.scout-${stage}.svc.cluster.local:5432/scout?sslmode=verify-full&sslrootcert=%2Frun%2Fscout-db-ca%2Fca.crt`,
        });
        expect(container?.volumeMounts).toContainEqual(
          expect.objectContaining({
            name: "homelab-ca",
            mountPath: "/run/scout-db-ca",
            readOnly: true,
          }),
        );
        expect(spec.volumes).toContainEqual(
          expect.objectContaining({
            name: "homelab-ca",
            configMap: expect.objectContaining({ name: "homelab-ca-bundle" }),
          }),
        );
      }
    },
  );
});
