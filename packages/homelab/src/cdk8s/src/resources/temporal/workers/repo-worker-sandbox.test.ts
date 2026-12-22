import { describe, expect, test } from "vitest";
import { z } from "zod/v4";
import promotionPolicy from "homelab/src/talos/seccomp/promotion-policy.json" with { type: "json" };
import {
  findTemporalResource,
  synthesizeTemporalResources,
} from "@shepherdjerred/homelab/cdk8s/src/temporal-test-resources.ts";

const SeccompProfileSchema = z.object({
  type: z.enum(["RuntimeDefault", "Localhost"]),
  localhostProfile: z.string().optional(),
});

const VolumeSchema = z.looseObject({
  name: z.string(),
  emptyDir: z
    .looseObject({
      medium: z.string().optional(),
      sizeLimit: z.string().optional(),
    })
    .optional(),
});

const DeploymentSpecSchema = z.looseObject({
  template: z.object({
    spec: z.looseObject({
      securityContext: z
        .looseObject({
          fsGroup: z.number().optional(),
          runAsNonRoot: z.boolean().optional(),
          seccompProfile: SeccompProfileSchema.optional(),
        })
        .optional(),
      initContainers: z.array(z.unknown()).optional(),
      tolerations: z.array(z.unknown()).optional(),
      volumes: z.array(VolumeSchema).optional(),
      containers: z.array(
        z.looseObject({
          name: z.string(),
          resources: z
            .looseObject({
              limits: z.record(z.string(), z.string()).optional(),
            })
            .optional(),
          volumeMounts: z
            .array(
              z.looseObject({
                mountPath: z.string(),
                name: z.string(),
              }),
            )
            .optional(),
          env: z.array(
            z.looseObject({
              name: z.string(),
              value: z.string().optional(),
            }),
          ),
          securityContext: z
            .looseObject({
              runAsUser: z.number().optional(),
              runAsGroup: z.number().optional(),
              runAsNonRoot: z.boolean().optional(),
              privileged: z.boolean().optional(),
              allowPrivilegeEscalation: z.boolean().optional(),
              readOnlyRootFilesystem: z.boolean().optional(),
              capabilities: z
                .object({
                  add: z.array(z.string()).optional(),
                  drop: z.array(z.string()).optional(),
                })
                .optional(),
              seccompProfile: SeccompProfileSchema.optional(),
            })
            .optional(),
        }),
      ),
    }),
  }),
});

describe("Temporal repo worker Codex remediation sandbox", () => {
  test("opts only temporal-repo-worker into the reviewed Talos seccomp profile while preserving non-root UID 1000 isolation", () => {
    const synthesized = synthesizeTemporalResources(
      ".test-synth-temporal-repo-sandbox",
    );
    const repo = DeploymentSpecSchema.parse(
      findTemporalResource(
        synthesized,
        "Deployment",
        "temporal-temporal-repo-worker",
      ).spec,
    );
    const podSpec = repo.template.spec;
    const container = podSpec.containers[0];
    if (container === undefined) {
      throw new Error("Missing temporal-repo-worker container");
    }

    expect(podSpec.securityContext).toMatchObject({
      fsGroup: 1000,
      runAsNonRoot: true,
    });
    expect(podSpec.securityContext?.seccompProfile).toBeUndefined();
    expect(podSpec.initContainers).toBeUndefined();
    expect(podSpec.tolerations).toBeUndefined();
    expect(
      container.env.find((variable) => variable.name === "AGENT_PROVIDER_UID"),
    ).toBeUndefined();
    expect(container.securityContext).toEqual({
      allowPrivilegeEscalation: false,
      capabilities: { drop: ["ALL"] },
      privileged: false,
      readOnlyRootFilesystem: false,
      runAsGroup: 1000,
      runAsNonRoot: true,
      runAsUser: 1000,
      seccompProfile: {
        type: "Localhost",
        localhostProfile: `profiles/${promotionPolicy.selected}`,
      },
    });

    for (const otherWorker of [
      "temporal-temporal-infra-worker",
      "temporal-temporal-scout-worker",
      "temporal-temporal-billing-worker",
      "temporal-temporal-home-worker",
      "temporal-temporal-reports-worker",
      "temporal-temporal-gateway",
      "temporal-temporal-discord-archive-worker",
      "temporal-temporal-glitter-context-worker",
    ]) {
      const other = DeploymentSpecSchema.parse(
        findTemporalResource(synthesized, "Deployment", otherWorker).spec,
      );
      expect(
        other.template.spec.containers[0]?.securityContext?.seccompProfile,
        otherWorker,
      ).toEqual({ type: "RuntimeDefault" });
      expect(
        other.template.spec.securityContext?.seccompProfile,
        otherWorker,
      ).toBeUndefined();
    }
  });

  test("mounts memory-backed 4Gi /tmp on repo and scout workers with 8Gi memory limits", () => {
    const synthesized = synthesizeTemporalResources(
      ".test-synth-temporal-tmp-memory",
    );

    for (const [deploymentName, volumeName] of [
      ["temporal-temporal-repo-worker", "repo-worker-tmp"],
      ["temporal-temporal-scout-worker", "scout-worker-tmp"],
    ] as const) {
      const deployment = DeploymentSpecSchema.parse(
        findTemporalResource(synthesized, "Deployment", deploymentName).spec,
      );
      const tmpVolume = deployment.template.spec.volumes?.find(
        (volume) => volume.name === volumeName,
      );
      expect(tmpVolume?.emptyDir, deploymentName).toEqual({
        medium: "Memory",
        sizeLimit: "4096Mi",
      });
      expect(
        deployment.template.spec.containers[0]?.resources?.limits?.["memory"],
        deploymentName,
      ).toBe("8192Mi");
      expect(
        deployment.template.spec.containers[0]?.volumeMounts?.some(
          (mount) => mount.mountPath === "/tmp" && mount.name === volumeName,
        ),
        deploymentName,
      ).toBe(true);
    }

    const infra = DeploymentSpecSchema.parse(
      findTemporalResource(
        synthesized,
        "Deployment",
        "temporal-temporal-infra-worker",
      ).spec,
    );
    const infraTmp = infra.template.spec.volumes?.find(
      (volume) => volume.name === "infra-worker-tmp",
    );
    expect(infraTmp?.emptyDir).toEqual({});
  });
});
