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
  persistentVolumeClaim: z.looseObject({ claimName: z.string() }).optional(),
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
      nodeSelector: z.record(z.string(), z.string()).optional(),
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

describe("Temporal workers with a Codex sandbox", () => {
  test("only the repo and Scout workers use the reviewed Talos seccomp profile, as non-root UID 1000", () => {
    const synthesized = synthesizeTemporalResources(
      ".test-synth-temporal-repo-sandbox",
    );
    for (const name of [
      "temporal-temporal-repo-worker",
      "temporal-temporal-scout-worker",
    ]) {
      const worker = DeploymentSpecSchema.parse(
        findTemporalResource(synthesized, "Deployment", name).spec,
      );
      const podSpec = worker.template.spec;
      const container = podSpec.containers[0];
      if (container === undefined) {
        throw new Error(`Missing container of ${name}`);
      }

      expect(podSpec.securityContext).toMatchObject({
        fsGroup: 1000,
        runAsNonRoot: true,
      });
      expect(podSpec.securityContext?.seccompProfile).toBeUndefined();
      expect(podSpec.initContainers).toMatchObject([
        {
          name: "empty-tmp",
          securityContext: {
            runAsUser: 1000,
            runAsNonRoot: true,
            privileged: false,
            allowPrivilegeEscalation: false,
          },
        },
      ]);
      expect(podSpec.tolerations).toBeUndefined();
      expect(podSpec.nodeSelector).toEqual({
        "kubernetes.io/hostname": "torvalds",
      });
      expect(
        container.env.find(
          (variable) => variable.name === "AGENT_PROVIDER_UID",
        ),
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
    }

    for (const otherWorker of [
      "temporal-temporal-infra-worker",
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

  test("mounts an exclusive disk-backed /tmp on the workers that clone the monorepo", () => {
    const synthesized = synthesizeTemporalResources(
      ".test-synth-temporal-tmp-disk",
    );

    for (const [deploymentName, claimName] of [
      ["temporal-temporal-repo-worker", "temporal-repo-worker-scratch"],
      ["temporal-temporal-scout-worker", "temporal-scout-worker-scratch"],
    ] as const) {
      const claim = findTemporalResource(
        synthesized,
        "PersistentVolumeClaim",
        claimName,
      );
      expect(claim.metadata, claimName).toMatchObject({
        annotations: { "argocd.argoproj.io/sync-wave": "3" },
        labels: { "velero.io/backup": "disabled" },
      });
      expect(claim.spec, claimName).toMatchObject({
        storageClassName: "zfs-hdd",
        resources: { requests: { storage: "64Gi" } },
      });

      const deployment = DeploymentSpecSchema.parse(
        findTemporalResource(synthesized, "Deployment", deploymentName).spec,
      );
      // The init container deletes everything in /tmp, so no other pod may
      // still be using the claim when a new one starts.
      expect(deployment, deploymentName).toMatchObject({
        strategy: { type: "Recreate" },
      });
      const tmpVolume = deployment.template.spec.volumes?.find(
        (volume) => volume.persistentVolumeClaim?.claimName === claimName,
      );
      expect(tmpVolume, deploymentName).toBeDefined();
      const tmpMount = { mountPath: "/tmp", name: tmpVolume?.name };
      const container = deployment.template.spec.containers[0];
      expect(container?.volumeMounts, deploymentName).toContainEqual(tmpMount);
      expect(container?.resources?.limits?.["memory"], deploymentName).toBe(
        "6144Mi",
      );
      expect(
        deployment.template.spec.initContainers,
        deploymentName,
      ).toMatchObject([
        {
          name: "empty-tmp",
          command: [
            "sh",
            "-c",
            String.raw`find /tmp -mindepth 1 -type d ! -perm -u=rwx -exec chmod u+rwx {} \; && find /tmp -mindepth 1 -delete`,
          ],
          volumeMounts: [tmpMount],
        },
      ]);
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
