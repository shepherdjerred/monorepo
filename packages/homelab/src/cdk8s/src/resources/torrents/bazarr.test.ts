import { describe, expect, test } from "vitest";
import { App, Chart, Size } from "cdk8s";
import { PersistentVolumeClaim } from "cdk8s-plus-31";
import { z } from "zod";
import { createBazarrDeployment } from "./bazarr.ts";

const MountSchema = z.object({
  mountPath: z.string(),
  subPath: z.string().optional(),
  readOnly: z.boolean().optional(),
});
const ContainerSchema = z.object({
  name: z.string(),
  env: z.array(
    z.object({
      name: z.string(),
      value: z.string().optional(),
      valueFrom: z
        .object({
          secretKeyRef: z.object({ name: z.string(), key: z.string() }),
        })
        .optional(),
    }),
  ),
  volumeMounts: z.array(MountSchema),
});
const DeploymentSchema = z.object({
  kind: z.literal("Deployment"),
  spec: z.object({
    template: z.object({
      metadata: z.object({ annotations: z.record(z.string(), z.string()) }),
      spec: z.object({
        containers: z.array(ContainerSchema),
        initContainers: z.array(z.object({ name: z.string() })),
      }),
    }),
  }),
});

function resources(): unknown[] {
  const app = new App();
  const chart = new Chart(app, "media", { namespace: "media" });
  const tv = new PersistentVolumeClaim(chart, "tv", {
    storage: Size.gibibytes(1),
  });
  const movies = new PersistentVolumeClaim(chart, "movies", {
    storage: Size.gibibytes(1),
  });
  createBazarrDeployment(chart, { tv, movies });
  return app.charts.flatMap((item) => item.toJson());
}

describe("Chinese subtitle integration", () => {
  test("mounts discovered providers without masking the built-in directory", () => {
    const deployments = resources().flatMap((resource) => {
      const parsed = DeploymentSchema.safeParse(resource);
      return parsed.success ? [parsed.data] : [];
    });
    const bazarr = deployments.find((deployment) =>
      deployment.spec.template.spec.initContainers.some(
        (c) => c.name === "configure-subtitle-providers",
      ),
    );
    if (!bazarr) throw new Error("Bazarr Deployment missing");
    const container = bazarr.spec.template.spec.containers[0];
    if (!container) throw new Error("Bazarr container missing");
    const directory = "/app/bazarr/bin/custom_libs/subliminal_patch/providers";
    for (const provider of ["subhd", "zimuku", "chinese_script", "assrt"]) {
      expect(container.volumeMounts).toContainEqual({
        mountPath: `${directory}/${provider}.py`,
        subPath: `${provider}.py`,
        readOnly: true,
      });
    }
    expect(
      container.volumeMounts.some((mount) => mount.mountPath === directory),
    ).toBe(false);
    expect(
      container.env.find((env) => env.name === "SUBHD_BROWSER_TOKEN"),
    ).toEqual({
      name: "SUBHD_BROWSER_TOKEN",
      valueFrom: {
        secretKeyRef: {
          name: "bazarr-browser-token",
          key: "BROWSER_TOKEN_BAZARR",
        },
      },
    });
    expect(
      bazarr.spec.template.metadata.annotations["checksum/subtitle-providers"],
    ).toMatch(/^[a-f0-9]{64}$/);
  });
});
