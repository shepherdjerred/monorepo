import { App, Chart, Size } from "cdk8s";
import path from "node:path";
import { parseAllDocuments, parseDocument } from "yaml";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import { ContainerEnvSchema } from "@shepherdjerred/homelab/cdk8s/src/testing/container-env-schema.ts";
import { VELERO_SCHEDULES } from "@shepherdjerred/homelab/cdk8s/src/resources/velero/velero-schedules.ts";
import {
  AGE_OBJECT_STORE_PROVIDER,
  AGE_PASSPHRASE_ENV,
  createVeleroApp,
  createVeleroSchedules,
  LEGACY_VELERO_STORAGE_LOCATION,
  MULTIPART_UPLOAD_MAX_PARTS,
  VELERO_OBJECT_STORE,
  VELERO_STORAGE_LOCATION,
  ZFS_STREAM_PART_SIZE,
  zfsRecoveryOptions,
} from "./velero.ts";

const PLUGIN_SOURCE = path.resolve(
  import.meta.dirname,
  "../../../../../../images/velero-plugin",
);

const ResourceSchema = z.object({
  kind: z.string(),
  metadata: z.object({ name: z.string() }).loose(),
  spec: z.unknown().optional(),
  data: z.record(z.string(), z.string()).optional(),
});

const ObjectStoreConfigSchema = z
  .object({ region: z.string(), s3Url: z.string() })
  .loose();

const VeleroApplicationSchema = z.object({
  source: z.object({
    helm: z.object({
      valuesObject: z.object({
        configuration: z.object({
          backupStorageLocation: z.array(
            z.object({
              name: z.string(),
              bucket: z.string(),
              provider: z.string(),
              prefix: z.string(),
              default: z.boolean(),
              config: ObjectStoreConfigSchema,
            }),
          ),
          volumeSnapshotLocation: z.array(
            z.object({
              name: z.string(),
              provider: z.string(),
              config: ObjectStoreConfigSchema.extend({
                bucket: z.string(),
                backupPathPrefix: z.string(),
                multiPartChunkSize: z.string(),
                encryption: z.literal("age").optional(),
              }),
            }),
          ),
          extraEnvVars: ContainerEnvSchema,
        }),
      }),
    }),
  }),
});

function veleroConfiguration() {
  const application = synthesize(createVeleroApp).find(
    (resource) => resource.kind === "Application",
  );
  return VeleroApplicationSchema.parse(application?.spec).source.helm
    .valuesObject.configuration;
}

function synthesize(create: (chart: Chart) => unknown) {
  const app = new App();
  create(new Chart(app, "velero-test"));
  return parseAllDocuments(app.synthYaml()).map((document) =>
    ResourceSchema.parse(document.toJSON()),
  );
}

test("only the monthly schedule skips snapshots of the Temporal PostgreSQL claim", () => {
  const manifests = synthesize(createVeleroSchedules);
  const policy = manifests.find((resource) => resource.kind === "ConfigMap");
  expect(policy?.metadata.name).toBe("velero-monthly-volume-policy");
  expect(policy?.metadata["namespace"]).toBe("velero");
  expect(parseDocument(policy?.data?.["policy.yaml"] ?? "").toJSON()).toEqual({
    version: "v1",
    volumePolicies: [
      {
        conditions: {
          pvcLabels: {
            application: "spilo",
            "cluster-name": "temporal-postgresql",
            team: "homelab",
          },
        },
        action: { type: "skip" },
      },
    ],
  });

  const scheduleTemplate = z.object({
    template: z.object({
      snapshotVolumes: z.literal(true),
      labelSelector: z.object({
        matchLabels: z.object({ "velero.io/backup": z.literal("enabled") }),
      }),
      resourcePolicy: z
        .object({ kind: z.literal("ConfigMap"), name: z.string() })
        .optional(),
    }),
  });
  const schedules = manifests.filter(
    (resource) => resource.kind === "Schedule",
  );
  expect(schedules).toHaveLength(4);
  for (const schedule of schedules) {
    expect(
      scheduleTemplate.parse(schedule.spec).template.resourcePolicy,
    ).toEqual(
      schedule.metadata.name === "monthly-backup-v2"
        ? { kind: "ConfigMap", name: policy?.metadata.name }
        : undefined,
    );
  }
});

describe("Velero object store", () => {
  // The plugin's expiry sweep refuses to delete when any storage location's
  // bucket or endpoint differs from the snapshot location's.
  test("every storage and snapshot location uses the one object store", () => {
    const configuration = veleroConfiguration();
    const locations = [
      ...configuration.backupStorageLocation.map((location) => ({
        bucket: location.bucket,
        ...location.config,
      })),
      ...configuration.volumeSnapshotLocation.map(
        (location) => location.config,
      ),
    ];
    expect(locations.length).toBeGreaterThan(2);
    for (const location of locations) {
      expect({
        bucket: location.bucket,
        region: location.region,
        s3Url: location.s3Url,
      }).toEqual(VELERO_OBJECT_STORE);
    }
  });
});

describe("Velero ZFS stream uploads", () => {
  test("ships readers first and restricts both independent switches to age locations", () => {
    const both = { sharedWrites: true, retryExpired: true };
    expect(zfsRecoveryOptions(false, both)).toEqual({});
    expect(zfsRecoveryOptions(true, both)).toEqual({
      encryption: "age",
      chainMode: "shared-v2",
      expiryRetry: "ttl-v1",
    });
    expect(zfsRecoveryOptions(true, { ...both, retryExpired: false })).toEqual({
      encryption: "age",
      chainMode: "shared-v2",
    });
    for (const { config } of veleroConfiguration().volumeSnapshotLocation) {
      expect(config).not.toHaveProperty("chainMode");
      expect(config).not.toHaveProperty("expiryRetry");
    }
  });
  test("every ZFS snapshot location streams with the shared part size", () => {
    const locations = veleroConfiguration().volumeSnapshotLocation;
    expect(locations.length).toBeGreaterThan(1);
    for (const location of locations) {
      expect(location.provider).toBe("openebs.io/zfspv-blockstore");
      expect(location.config.multiPartChunkSize).toBe(
        ZFS_STREAM_PART_SIZE.asString(),
      );
    }
  });

  test("every schedule streams to its own encrypted location", () => {
    const locations = veleroConfiguration().volumeSnapshotLocation;
    const encrypted = locations.filter(
      (location) => location.config.encryption === "age",
    );
    expect(encrypted.map((location) => location.name).toSorted()).toEqual(
      VELERO_SCHEDULES.map((schedule) => schedule.snapshotLocation).toSorted(),
    );
    // Encrypted streams never share a path prefix with plaintext ones, so a
    // location can only ever read its own format.
    for (const location of locations) {
      expect(location.config.backupPathPrefix).toBe(
        location.config.encryption === "age" ? "zfspv-age" : "zfspv-incr",
      );
    }
  });

  test("a full stream of a 1 TiB volume fits in one upload", () => {
    const ceiling =
      ZFS_STREAM_PART_SIZE.toMebibytes() * MULTIPART_UPLOAD_MAX_PARTS;
    expect(ceiling).toBeGreaterThanOrEqual(Size.tebibytes(1).toMebibytes());
  });
});

describe("Velero client-side encryption", () => {
  test("new backups go to the encrypted storage location; the plaintext one stays readable", () => {
    const locations = veleroConfiguration().backupStorageLocation;
    expect(
      locations.map(({ name, provider, prefix, default: isDefault }) => ({
        name,
        provider,
        prefix,
        isDefault,
      })),
    ).toEqual([
      {
        name: VELERO_STORAGE_LOCATION,
        provider: AGE_OBJECT_STORE_PROVIDER,
        prefix: "torvalds/age/backups/",
        isDefault: true,
      },
      {
        name: LEGACY_VELERO_STORAGE_LOCATION,
        provider: "aws",
        prefix: "torvalds/backups/",
        isDefault: false,
      },
    ]);
    const schedules = synthesize(createVeleroApp).filter(
      (resource) => resource.kind === "Schedule",
    );
    expect(schedules).toHaveLength(VELERO_SCHEDULES.length);
    for (const schedule of schedules) {
      expect(schedule.spec).toMatchObject({
        template: { storageLocation: VELERO_STORAGE_LOCATION },
      });
    }
  });

  test("the passphrase reaches only the Velero server, from 1Password", () => {
    expect(veleroConfiguration().extraEnvVars).toEqual([
      {
        name: "ERRORS_DSN",
        value:
          "http://16d9bbdb84cc470cb4e7cb0de5cf0f93@errors-ingest.errors.svc.cluster.local:7371/46",
      },
      {
        name: AGE_PASSPHRASE_ENV,
        valueFrom: {
          secretKeyRef: { name: "velero-backup-encryption", key: "passphrase" },
        },
      },
    ]);
    const item = synthesize(createVeleroApp).find(
      (resource) =>
        resource.kind === "OnePasswordItem" &&
        resource.metadata.name === "velero-backup-encryption",
    );
    expect(item?.metadata["namespace"]).toBe("velero");
  });

  test("the provider, config value and variable match the plugin's Go source", async () => {
    const objectStore = await Bun.file(
      path.join(PLUGIN_SOURCE, "object_store.go"),
    ).text();
    const ageStream = await Bun.file(
      path.join(PLUGIN_SOURCE, "age_stream.go"),
    ).text();
    expect(objectStore).toContain(
      `AgeObjectStoreName = "${AGE_OBJECT_STORE_PROVIDER}"`,
    );
    expect(ageStream).toContain(`AgePassphraseEnv = "${AGE_PASSPHRASE_ENV}"`);
    expect(ageStream).toContain(`EncryptionAge = "age"`);
  });
});
