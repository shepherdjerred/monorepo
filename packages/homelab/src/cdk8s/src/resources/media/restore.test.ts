import { App } from "cdk8s";
import { expect, test } from "vitest";
import { z } from "zod";
import {
  getPvcBackupLabels,
  getPvcBackupPolicy,
  MEDIA_RESTORE_CLAIMS,
  MEDIA_RESTORE_NAMESPACE,
} from "@shepherdjerred/homelab/cdk8s/src/backup-policy/pvc-backup-policy.ts";
import { createMediaChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/media/media.ts";
import { prepareDockerHubPullSecrets } from "@shepherdjerred/homelab/cdk8s/src/dockerhub-pull-secrets.ts";
import { resetProbeRegistry } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/probe-registry.ts";

const claims = [
  "bazarr-pvc",
  "maintainerr-pvc",
  "pgdata-media-postgresql-0",
  "prowlarr-pvc",
  "radarr-pvc",
  "recyclarr-pvc",
  "seerr-pvc",
  "sonarr-pvc",
  "tautulli-pvc",
];

test("only the nine Media rollback claims get disposable copies, with sources still protected", () => {
  expect(MEDIA_RESTORE_NAMESPACE).toBe("media-restore-68b9fb7f");
  expect(MEDIA_RESTORE_CLAIMS).toEqual(claims);
  for (const claim of claims) {
    expect(
      getPvcBackupLabels(getPvcBackupPolicy("media", claim)),
    ).toMatchObject({
      "velero.io/backup": "enabled",
      "velero.io/exclude-from-backup": "false",
    });
    expect(
      getPvcBackupLabels(getPvcBackupPolicy(MEDIA_RESTORE_NAMESPACE, claim)),
    ).toEqual({
      "velero.io/backup": "disabled",
      "velero.io/exclude-from-backup": "true",
    });
  }
});

test("Media renders a restricted empty recovery destination without credentials, workloads or production mounts", async () => {
  resetProbeRegistry();
  const app = new App();
  await createMediaChart(app, "docker.io/shepherdjerred/media:delivery-recipe");
  prepareDockerHubPullSecrets(app);
  const objects = z
    .array(
      z.looseObject({
        kind: z.string(),
        metadata: z.looseObject({
          name: z.string(),
          namespace: z.string().optional(),
          labels: z.record(z.string(), z.string()).optional(),
        }),
      }),
    )
    .parse(app.charts[0]?.toJson());
  const namespace = MEDIA_RESTORE_NAMESPACE;
  const selected = objects.filter(
    (object) =>
      object.kind === "PersistentVolumeClaim" &&
      object.metadata.labels?.["backup.sjer.red/media-recovery"] === "legacy",
  );
  expect(selected.map((object) => object.metadata.name).toSorted()).toEqual(
    claims.filter((name) => name !== "pgdata-media-postgresql-0"),
  );
  expect(
    selected.every((object) => object.metadata.namespace === "media"),
  ).toBe(true);
  const destination = objects.filter(
    (object) => object.metadata.namespace === namespace,
  );
  expect(
    objects.find(
      (object) =>
        object.kind === "Namespace" && object.metadata.name === namespace,
    ),
  ).toMatchObject({
    metadata: {
      labels: { "pod-security.kubernetes.io/enforce": "restricted" },
    },
  });
  expect(destination).toHaveLength(3);
  expect(destination).toContainEqual({
    apiVersion: "v1",
    kind: "ServiceAccount",
    metadata: { name: "default", namespace },
    automountServiceAccountToken: false,
  });
  expect(
    destination.find((object) => object.kind === "NetworkPolicy"),
  ).toMatchObject({
    spec: {
      podSelector: {},
      policyTypes: ["Ingress", "Egress"],
      ingress: [],
      egress: [],
    },
  });
  expect(
    destination.find((object) => object.kind === "ResourceQuota"),
  ).toMatchObject({
    spec: {
      hard: {
        persistentvolumeclaims: "9",
        pods: "1",
        secrets: "0",
        services: "0",
        "count/jobs.batch": "0",
        "count/deployments.apps": "0",
        "count/statefulsets.apps": "0",
        "count/rolebindings.rbac.authorization.k8s.io": "0",
      },
    },
  });
});
