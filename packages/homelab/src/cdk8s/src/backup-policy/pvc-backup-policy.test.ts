import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { App, Chart, Size } from "cdk8s";
import { parseAllDocuments } from "yaml";
import { z } from "zod";
import { setupCharts } from "@shepherdjerred/homelab/cdk8s/src/setup-charts.ts";
import { CLUSTER_ADMISSION_CHART } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/baseline-charts.ts";
import { transitionRendering } from "@shepherdjerred/homelab/cdk8s/src/release-configuration.ts";
import { ZfsNvmeVolume } from "@shepherdjerred/homelab/cdk8s/src/misc/storage/zfs-nvme-volume.ts";
import { createStorageClasses } from "@shepherdjerred/homelab/cdk8s/src/misc/storage/storage-classes.ts";
import {
  getPvcBackupLabels,
  getPvcBackupPolicy,
  PVC_BACKUP_POLICY,
  PvcBackupPolicyEntrySchema,
  RECOVERY_PROFILES,
  pvcBackupPolicyKey,
} from "./pvc-backup-policy.ts";
import {
  createPvcBackupAdmissionPolicies,
  PVC_BACKUP_ADMISSION_BINDING_SYNC_WAVE,
  PVC_BACKUP_ADMISSION_POLICY_SYNC_WAVE,
} from "@shepherdjerred/homelab/cdk8s/src/resources/pvc-backup-admission.ts";

import { KubernetesManifestSchema } from "@shepherdjerred/homelab/cdk8s/src/testing/synth-manifests.ts";

const OperatorPostgresqlSchema = z.object({
  kind: z.literal("postgresql"),
  metadata: z.object({
    name: z.string(),
    namespace: z.string(),
  }),
  spec: z.object({
    numberOfInstances: z.number().int().positive(),
  }),
});

const MutatingAdmissionPolicySchema = z.object({
  kind: z.literal("MutatingAdmissionPolicy"),
  spec: z.object({
    matchConstraints: z.object({
      matchPolicy: z.literal("Equivalent"),
      namespaceSelector: z.object({}),
      objectSelector: z.object({}),
    }),
  }),
});

const ValidatingAdmissionPolicySchema = z.object({
  kind: z.literal("ValidatingAdmissionPolicy"),
  metadata: z.object({
    name: z.literal("pvc-backup-policy.sjer.red"),
  }),
  spec: z.object({
    matchConditions: z.array(
      z.object({
        name: z.string(),
        expression: z.string(),
      }),
    ),
  }),
});

const tempDirectories: string[] = [];

it("requires a recovery boundary for each protected volume", () => {
  const db = getPvcBackupPolicy("scout-prod", "pgdata-scout-prod-postgresql-0");
  expect(db.recoveryProfile).toBe("postgresql");
  for (const recoveryProfile of [undefined, "mixed", "scout-lake"]) {
    expect(
      PvcBackupPolicyEntrySchema.safeParse({ ...db, recoveryProfile }).success,
    ).toBe(false);
  }
  for (const entry of PVC_BACKUP_POLICY) {
    if (entry.backup !== "enabled") continue;
    if (!entry.recoveryProfile) throw new Error(entry.name);
    const recovery = RECOVERY_PROFILES[entry.recoveryProfile];
    expect(recovery.objective).not.toBe("");
    expect(recovery.source).not.toBe("");
  }
});

it.each(["scout-prod", "scout-beta"])(
  "keeps %s covered pending independent recovery",
  (stage) => {
    expect(getPvcBackupPolicy(stage, "scout-storage-claim")).toMatchObject({
      backup: "enabled",
      recoveryProfile: "scout-lake",
    });
    const exclusion = {
      ...getPvcBackupPolicy(stage, "scout-storage-claim"),
      backup: "disabled",
    };
    expect(PvcBackupPolicyEntrySchema.safeParse(exclusion).success).toBe(false);
    const sha256 = "a".repeat(64);
    const other = stage === "scout-prod" ? "scout-beta" : "scout-prod";
    expect(
      PvcBackupPolicyEntrySchema.safeParse({
        ...exclusion,
        recoveryReceipt: { namespace: other, sha256 },
      }).success,
    ).toBe(false);
    expect(
      getPvcBackupLabels(
        PvcBackupPolicyEntrySchema.parse({
          ...exclusion,
          recoveryReceipt: { namespace: stage, sha256 },
        }),
      )["velero.io/exclude-from-backup"],
    ).toBe("true");
    expect(
      getPvcBackupPolicy(stage, `pgdata-${stage}-postgresql-0`),
    ).toMatchObject({
      backup: "enabled",
      recoveryProfile: "postgresql",
    });
  },
);

afterEach(async () => {
  await Promise.all(
    tempDirectories
      .splice(0)
      .map((directory) => rm(directory, { force: true, recursive: true })),
  );
});

it.each([
  "data-filer-seaweedfs-filer-0",
  "data-seaweedfs-seaweedfs-master-0",
  "data-seaweedfs-volume-0",
  "idx-seaweedfs-volume-0",
])(
  "excludes SeaweedFS's %s from Velero; filer.backup copies its objects",
  (name) => {
    expect(getPvcBackupLabels(getPvcBackupPolicy("seaweedfs", name))).toEqual({
      "velero.io/backup": "disabled",
      "velero.io/exclude-from-backup": "true",
    });
  },
);

it.each(["tracker", "media", "experiments", "mail"])(
  "includes %s's operator-managed database in backups",
  (namespace) => {
    expect(
      getPvcBackupLabels(
        getPvcBackupPolicy(namespace, `pgdata-${namespace}-postgresql-0`),
      ),
    ).toEqual({
      "velero.io/backup": "enabled",
      "velero.io/exclude-from-backup": "false",
    });
  },
);

it("retires per-app tailnet state while protecting the Delivery catalog", () => {
  expect(
    PVC_BACKUP_POLICY.map((entry) =>
      pvcBackupPolicyKey(entry.namespace, entry.name),
    ),
  ).not.toContain(pvcBackupPolicyKey("delivery", "delivery-tailnet-state"));
  expect(
    getPvcBackupPolicy("delivery", "pgdata-delivery-postgresql-0").backup,
  ).toBe("enabled");
});

it("excludes Media's artwork cache from Velero; the API refetches it from TMDB", () => {
  expect(
    getPvcBackupLabels(getPvcBackupPolicy("media", "media-artwork-cache")),
  ).toEqual({
    "velero.io/backup": "disabled",
    "velero.io/exclude-from-backup": "true",
  });
});

it.each([
  ["stash", "stash-media"],
  ["stash", "stash-generated"],
  ["media", "streambot-subs-cache-pvc"],
  ["media", "streambot-music-pvc"],
] as const)(
  "excludes bulk media and rebuildable cache PVC %s/%s from Velero",
  (namespace, name) => {
    expect(getPvcBackupLabels(getPvcBackupPolicy(namespace, name))).toEqual({
      "velero.io/backup": "disabled",
      "velero.io/exclude-from-backup": "true",
    });
  },
);

it.each([
  ["stash", "stash-state"],
  ["media", "streambot-state-pvc"],
  ["scout-prod", "scout-storage-claim"],
  ["scout-beta", "scout-storage-claim"],
] as const)(
  "keeps active durable state PVC %s/%s enabled in Velero backups",
  (namespace, name) => {
    expect(getPvcBackupLabels(getPvcBackupPolicy(namespace, name))).toEqual({
      "velero.io/backup": "enabled",
      "velero.io/exclude-from-backup": "false",
    });
  },
);

it("classifies every PVC uniquely as enabled or disabled, including Storm Account, Hub Security, the RAM golden workspace, and the isolated Media recovery copies", () => {
  const keys = PVC_BACKUP_POLICY.map((entry) =>
    pvcBackupPolicyKey(entry.namespace, entry.name),
  );
  expect(keys.length).toBeGreaterThan(0);
  expect(new Set(keys).size).toBe(keys.length);
  const enabled = PVC_BACKUP_POLICY.filter(
    (entry) => entry.backup === "enabled",
  );
  const disabled = PVC_BACKUP_POLICY.filter(
    (entry) => entry.backup === "disabled",
  );
  expect(enabled.length).toBeGreaterThan(0);
  expect(disabled.length).toBeGreaterThan(0);
  expect(enabled.length + disabled.length).toBe(PVC_BACKUP_POLICY.length);
  expect(getPvcBackupPolicy("storm-account", "storm-account-data").backup).toBe(
    "enabled",
  );
  expect(
    getPvcBackupPolicy("temporal", "temporal-git-mirror-cache").backup,
  ).toBe("disabled");
  // Temporal creates it, so no rendered claim carries its labels.
  expect(
    getPvcBackupPolicy("woodpecker-ci", "woodpecker-workspace-golden-ram")
      .backup,
  ).toBe("disabled");
  expect(
    getPvcBackupPolicy("minecraft-tsmc", "minecraft-tsmc-livemap").backup,
  ).toBe("disabled");
  expect(
    getPvcBackupPolicy("minecraft-tsmc", "datadir-minecraft-tsmc-0").backup,
  ).toBe("enabled");
  expect(
    getPvcBackupPolicy(
      "ops-restore-rehearsal-incremental",
      "delivery-tsmc-journal",
    ).backup,
  ).toBe("disabled");
  expect(
    getPvcBackupPolicy("minecraft-tsmc-restore", "datadir-minecraft-tsmc-0")
      .backup,
  ).toBe("disabled");
  expect(
    getPvcBackupPolicy(
      "minecraft-tsmc-restore-3e5117f2",
      "datadir-minecraft-tsmc-0",
    ).backup,
  ).toBe("disabled");
});

type BackupPolicyAuditState = {
  pvcCount: number;
  operatorManagedPvcCount: number;
  admissionKinds: Map<string, number>;
};

function verifyOperatorPostgresqlPvcs(manifest: unknown): number {
  const operatorPostgresql = OperatorPostgresqlSchema.safeParse(manifest);
  if (!operatorPostgresql.success) {
    return 0;
  }
  const { metadata, spec } = operatorPostgresql.data;
  for (let index = 0; index < spec.numberOfInstances; index += 1) {
    const name = `pgdata-${metadata.name}-${index.toString()}`;
    const policy = getPvcBackupPolicy(metadata.namespace, name);
    expect(policy).toMatchObject({
      namespace: metadata.namespace,
      name,
    });
  }
  return spec.numberOfInstances;
}

function inspectSynthesizedManifest(
  filename: string,
  manifest: unknown,
  state: BackupPolicyAuditState,
): void {
  const parsed = KubernetesManifestSchema.safeParse(manifest);
  if (!parsed.success) {
    return;
  }
  // `cluster-admission` mirrors the root's admission objects one for one
  // (cluster-baseline.test.ts), so count each policy where the root has it.
  if (filename !== `${CLUSTER_ADMISSION_CHART}.k8s.yaml`) {
    const currentCount = state.admissionKinds.get(parsed.data.kind) ?? 0;
    state.admissionKinds.set(parsed.data.kind, currentCount + 1);
  }
  if (parsed.data.metadata.name === "delivery-tsmc-copy-reclaim.sjer.red") {
    const key = `copy:${parsed.data.kind}`;
    state.admissionKinds.set(key, (state.admissionKinds.get(key) ?? 0) + 1);
  }
  if (
    parsed.data.kind === "MutatingAdmissionPolicy" &&
    parsed.data.metadata.name.startsWith("pvc-backup-")
  ) {
    expect(
      MutatingAdmissionPolicySchema.parse(manifest).spec.matchConstraints,
    ).toEqual({
      matchPolicy: "Equivalent",
      namespaceSelector: {},
      objectSelector: {},
    });
  }
  state.operatorManagedPvcCount += verifyOperatorPostgresqlPvcs(manifest);
  if (parsed.data.kind !== "PersistentVolumeClaim") {
    return;
  }
  state.pvcCount += 1;
  const namespace = parsed.data.metadata.namespace;
  if (namespace === undefined) {
    throw new Error(
      `Synthesized PVC ${parsed.data.metadata.name} has no namespace`,
    );
  }
  const policy = getPvcBackupPolicy(namespace, parsed.data.metadata.name);
  expect(parsed.data.metadata.labels).toMatchObject(getPvcBackupLabels(policy));
}

describe("PVC backup policy", () => {
  it("classifies every synthesized and operator-managed PVC", async () => {
    const outdir = await mkdtemp(
      path.join(tmpdir(), "pvc-backup-policy-synth-"),
    );
    tempDirectories.push(outdir);
    const app = new App({ outdir });
    await setupCharts(app);
    app.synth();

    const state: BackupPolicyAuditState = {
      pvcCount: 0,
      operatorManagedPvcCount: 0,
      admissionKinds: new Map<string, number>(),
    };
    for (const filename of await readdir(outdir)) {
      if (!filename.endsWith(".yaml")) {
        continue;
      }
      const rendered = await Bun.file(path.join(outdir, filename)).text();
      for (const document of parseAllDocuments(rendered)) {
        inspectSynthesizedManifest(filename, document.toJS(), state);
      }
    }

    const { pvcCount, operatorManagedPvcCount, admissionKinds } = state;
    expect(pvcCount).toBeGreaterThan(0);
    expect(operatorManagedPvcCount).toBeGreaterThan(0);
    // Includes one CI RAM scratch mutation per lane profile (verify,
    // verify-extended, browser, tofu-validate), the golden workspace clone
    // mutation, the RAM workspace route mutation, the RAM golden seed's
    // read-only NVMe golden mounts and the torvalds request overcommit.
    expect(admissionKinds.get("MutatingAdmissionPolicy")).toBe(12);
    expect(admissionKinds.get("MutatingAdmissionPolicyBinding")).toBe(12);
    // The retired TSMC restoration controller no longer owns a copy guard.
    expect(admissionKinds.has("copy:ValidatingAdmissionPolicy")).toBe(false);
    expect(admissionKinds.has("copy:ValidatingAdmissionPolicyBinding")).toBe(
      false,
    );
    // PVC backup, ArgoCD lifecycle, CI pod, RAM scratch, workspace clone and
    // RAM workspace route guards, mc-harness sandbox pods, the read-only Forum
    // observer CONNECT guard, and the image-digest ValidatingAdmissionPolicy
    // remain. Renovate verification adds separate Job, Pod and request guards.
    // Transition rendering adds the Application source-writer policy.
    const validating = transitionRendering() ? 13 : 12;
    expect(admissionKinds.get("ValidatingAdmissionPolicy")).toBe(validating);
    expect(admissionKinds.get("ValidatingAdmissionPolicyBinding")).toBe(
      validating,
    );
  }, 20_000);

  it("syncs admission policy updates before PVC changes", () => {
    const app = new App();
    const chart = new Chart(app, "pvc-backup-admission");
    createPvcBackupAdmissionPolicies(chart);
    const admissionObjects = parseAllDocuments(app.synthYaml())
      .map((document) => KubernetesManifestSchema.parse(document.toJS()))
      .filter((manifest) => manifest.kind.includes("AdmissionPolicy"));

    expect(admissionObjects).toHaveLength(6);
    for (const manifest of admissionObjects) {
      const expectedWave = manifest.kind.endsWith("Binding")
        ? PVC_BACKUP_ADMISSION_BINDING_SYNC_WAVE
        : PVC_BACKUP_ADMISSION_POLICY_SYNC_WAVE;
      expect(manifest.metadata.annotations).toEqual({
        "argocd.argoproj.io/sync-wave": expectedWave,
      });
    }
  });

  it("checks deletion timestamp presence without reading an absent field", () => {
    const app = new App();
    const chart = new Chart(app, "pvc-backup-admission");
    createPvcBackupAdmissionPolicies(chart);
    const policy = parseAllDocuments(app.synthYaml())
      .map((document) =>
        ValidatingAdmissionPolicySchema.safeParse(document.toJS()),
      )
      .find((result) => result.success);
    if (!policy?.success) {
      throw new Error(
        "PVC backup ValidatingAdmissionPolicy was not synthesized",
      );
    }

    expect(policy.data.spec.matchConditions).toEqual([
      {
        name: "not-terminating",
        expression: "!has(object.metadata.deletionTimestamp)",
      },
    ]);
  });

  /**
   * Woodpecker names each workspace claim after its workflow, so no inventory
   * can list them; they are classified by class and namespace instead. Scoped
   * that tightly so the rule cannot excuse any other unlisted claim.
   */
  it("excludes CI workspace claims by class, only in the CI namespace", () => {
    const app = new App();
    const chart = new Chart(app, "pvc-backup-admission");
    createPvcBackupAdmissionPolicies(chart);
    const variables = parseAllDocuments(app.synthYaml())
      .map((document) =>
        z
          .object({
            kind: z.literal("ValidatingAdmissionPolicy"),
            spec: z.object({
              variables: z.array(
                z.object({ name: z.string(), expression: z.string() }),
              ),
            }),
          })
          .safeParse(document.toJS()),
      )
      .find((result) => result.success)?.data?.spec.variables;
    const expression = (name: string): string => {
      const found = variables?.find((variable) => variable.name === name);
      if (found === undefined) throw new Error(`no ${name} variable`);
      return found.expression;
    };

    // The NVMe and RAM workspace classes, each deleting its volume with the claim.
    const workspace =
      'object.metadata.namespace == \'woodpecker-ci\' && has(object.spec.storageClassName) && object.spec.storageClassName in ["ci-workspace", "ci-workspace-ram"]';
    expect(expression("excluded")).toContain(`|| (${workspace})`);
    expect(expression("included")).not.toContain("ci-workspace");
  });

  /**
   * The class a workspace claim is excluded by must actually delete its
   * volume and only provision on the CI node, or the exclusion would excuse
   * data that accumulates on the production node.
   */
  it("deletes CI workspace volumes and provisions them only on liskov", () => {
    const app = new App();
    createStorageClasses(new Chart(app, "storage"));
    const storageClass = parseAllDocuments(app.synthYaml())
      .map((document) =>
        z
          .object({
            kind: z.literal("StorageClass"),
            metadata: z.object({ name: z.literal("ci-workspace") }),
            reclaimPolicy: z.string(),
            allowedTopologies: z.array(z.unknown()),
          })
          .loose()
          .safeParse(document.toJS()),
      )
      .find((result) => result.success);
    if (storageClass?.success !== true) {
      throw new Error("ci-workspace StorageClass not synthesized");
    }
    expect(storageClass.data.reclaimPolicy).toBe("Delete");
    expect(storageClass.data.allowedTopologies).toEqual([
      {
        matchLabelExpressions: [
          { key: "kubernetes.io/hostname", values: ["liskov"] },
        ],
      },
    ]);
  });

  it("fails synthesis for an unclassified ZFS PVC", () => {
    const app = new App();
    const chart = new Chart(app, "unknown-pvc", {
      namespace: "test-unknown",
    });
    expect(
      () =>
        new ZfsNvmeVolume(chart, "missing-policy-entry", {
          storage: Size.gibibytes(1),
        }),
    ).toThrow(
      "PVC test-unknown/missing-policy-entry is missing from the explicit backup policy",
    );
  });
});

describe("PostgreSQL restore backup policy", () => {
  it("retains every PostgreSQL source backup after retiring the PG18 restore copies", () => {
    const clusters = [
      ["scout-beta", "scout-beta", "scout-beta"],
      ["grafana", "prometheus", "grafana"],
      ["scout-prod", "scout-prod", "scout-prod"],
      ["temporal", "temporal", "temporal"],
      ["woodpecker", "woodpecker", "woodpecker"],
    ] as const;
    for (const [rehearsal, sourceNamespace, cluster] of clusters) {
      const name = `pgdata-${cluster}-postgresql-0`;
      expect(getPvcBackupPolicy(sourceNamespace, name).backup).toBe("enabled");
      expect(() =>
        getPvcBackupPolicy(`pg18-rehearsal-${rehearsal}`, name),
      ).toThrow("missing from the explicit backup policy");
    }
  });
});
