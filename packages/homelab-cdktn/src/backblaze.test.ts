import { expect, test } from "vitest";
import { z } from "zod";
import { HOMELAB_VAULT_ID } from "#src/onepassword.ts";
import { useSynthesizedApp } from "#src/testing.ts";

const ConfigurationSchema = z.looseObject({
  terraform: z.looseObject({
    encryption: z.unknown(),
    required_providers: z.record(
      z.string(),
      z.object({ source: z.string(), version: z.string() }),
    ),
    required_version: z.string(),
  }),
  locals: z.record(z.string(), z.unknown()),
  variable: z.record(z.string(), z.unknown()),
  resource: z.record(z.string(), z.record(z.string(), z.unknown())),
  output: z.record(z.string(), z.unknown()),
});

const readStack = useSynthesizedApp();
const backblaze = () => readStack("backblaze", ConfigurationSchema);

const KEYS = ["etcd_snapshots", "postgres_wal", "seaweedfs_backups", "velero"];

const KEY_ID = "${b2_application_key.backup[each.key].application_key_id}";
const SECRET = "${b2_application_key.backup[each.key].application_key}";

test("backblaze keeps the bucket, key and item addresses of its state", () => {
  const { resource, output, locals } = backblaze();
  expect(Object.keys(resource).toSorted()).toEqual([
    "b2_application_key",
    "b2_bucket",
    "onepassword_item",
  ]);
  expect(Object.keys(resource["b2_bucket"] ?? {}).toSorted()).toEqual(KEYS);
  expect(Object.keys(resource["b2_application_key"] ?? {}).toSorted()).toEqual([
    "backup",
    "inventory",
  ]);
  expect(Object.keys(resource["onepassword_item"] ?? {}).toSorted()).toEqual([
    "backup",
    "inventory_item",
  ]);
  expect(Object.keys(output).toSorted()).toEqual([
    "bucket_names",
    "region",
    "s3_endpoint",
  ]);
  expect(locals).toEqual({
    bucket_ids: Object.fromEntries(
      KEYS.map((key) => [key, `\${b2_bucket.${key}.bucket_id}`]),
    ),
  });
});

test("the inventory key can list versions only in the four backup buckets", () => {
  const { resource } = backblaze();
  const key = z
    .object({ bucket_ids: z.array(z.string()) })
    .parse(resource["b2_application_key"]?.["inventory"]);
  expect(resource["b2_application_key"]?.["inventory"]).toMatchObject({
    key_name: "backblaze-inventory",
    capabilities: ["listFiles"],
  });
  expect(key.bucket_ids.toSorted()).toEqual(
    KEYS.map((bucket) => `\${b2_bucket.${bucket}.bucket_id}`),
  );
  expect(resource["onepassword_item"]?.["inventory_item"]).toMatchObject({
    title: "backblaze-inventory",
  });
});

test("every bucket is private, protected and expires only hidden versions", () => {
  const { resource } = backblaze();
  const buckets = resource["b2_bucket"] ?? {};
  const hiddenDaysByBucket: Record<string, number> = {
    etcd_snapshots: 1,
    seaweedfs_backups: 30,
    velero: 1,
    postgres_wal: 1,
  };
  for (const key of KEYS) {
    const defaultRule = {
      file_name_prefix: "",
      days_from_starting_to_canceling_unfinished_large_files: 7,
      days_from_hiding_to_deleting: hiddenDaysByBucket[key],
    };
    expect(buckets[key], key).toMatchObject({
      bucket_type: "allPrivate",
      lifecycle: { prevent_destroy: true },
      lifecycle_rules:
        key === "seaweedfs_backups"
          ? expect.arrayContaining([defaultRule])
          : [defaultRule],
    });
  }
  // The SeaweedFS lock has no default retention, so gc/ stays deletable.
  expect(buckets["seaweedfs_backups"]).toHaveProperty(
    "file_lock_configuration",
    [{ is_file_lock_enabled: true }],
  );
  expect(buckets["etcd_snapshots"]).toHaveProperty("file_lock_configuration", [
    {
      default_retention: {
        mode: "governance",
        period: { duration: 7, unit: "days" },
      },
      is_file_lock_enabled: true,
    },
  ]);
  expect(buckets["velero"]).not.toHaveProperty("file_lock_configuration");
  expect(buckets["postgres_wal"]).not.toHaveProperty("file_lock_configuration");
});

test("shortens retention only for hidden versions of the reviewed staging paths", () => {
  const { resource } = backblaze();
  const bucket = z
    .object({
      lifecycle_rules: z.array(z.looseObject({ file_name_prefix: z.string() })),
    })
    .parse(resource["b2_bucket"]?.["seaweedfs_backups"]);
  expect(bucket.lifecycle_rules).toHaveLength(6);
  const scoped = bucket.lifecycle_rules.filter(
    (rule) => rule.file_name_prefix !== "",
  );
  expect(scoped.map((rule) => rule.file_name_prefix).toSorted()).toEqual([
    "crypt/delivery-artifacts/sites/scout-design-system/.rclone_temp_multipart_",
    "crypt/delivery-artifacts/sites/scout-frontend-beta/.rclone_temp_multipart_",
    "crypt/delivery-artifacts/sites/scout-frontend/.rclone_temp_multipart_",
    "crypt/delivery-artifacts/sites/ts-mc-docs/.rclone_temp_multipart_",
    "crypt/git-backups/shepherdjerred/monorepo/snapshots/.rclone_temp_multipart_",
  ]);
  for (const rule of scoped) {
    expect(rule).toEqual({
      file_name_prefix: rule.file_name_prefix,
      days_from_hiding_to_deleting: 1,
    });
  }
});

test("each scoped key is written to its own item, with Velero's credentials file after the key fields", () => {
  const { resource } = backblaze();
  const key = z
    .looseObject({ for_each: z.record(z.string(), z.unknown()) })
    .parse(resource["b2_application_key"]?.["backup"]);
  expect(Object.keys(key.for_each).toSorted()).toEqual(KEYS);
  expect(key).toMatchObject({
    key_name: "${each.value.title}",
    capabilities: "${each.value.capabilities}",
    bucket_ids: ["${local.bucket_ids[each.key]}"],
  });
  expect(resource["onepassword_item"]?.["backup"]).toEqual({
    for_each: key.for_each,
    vault: HOMELAB_VAULT_ID,
    title: "${each.value.title}",
    category: "secure_note",
    section: [
      {
        label: "credentials",
        // One ordered list: a literal `field` beside a `dynamic` one would
        // be expanded after it, because cdktn sorts `dynamic` first.
        dynamic: {
          field: [
            {
              for_each: [true],
              content: {
                label: "B2_ACCESS_KEY_ID",
                type: "CONCEALED",
                value: KEY_ID,
              },
            },
            {
              for_each: [true],
              content: {
                label: "B2_SECRET_ACCESS_KEY",
                type: "CONCEALED",
                value: SECRET,
              },
            },
            {
              for_each: "${each.value.aws_credentials_file ? [true] : []}",
              content: {
                label: "cloud",
                type: "CONCEALED",
                value: `[default]\naws_access_key_id=${KEY_ID}\naws_secret_access_key=${SECRET}\n`,
              },
            },
          ],
        },
      },
    ],
  });
});

test("the etcd snapshot key can neither read a snapshot nor bypass its lock", () => {
  const { resource } = backblaze();
  expect(resource["b2_application_key"]?.["backup"]).toMatchObject({
    for_each: {
      etcd_snapshots: {
        capabilities: ["listBuckets", "listFiles", "writeFiles", "deleteFiles"],
      },
    },
  });
});

test("backblaze encrypts state and plans and keeps its lock constraints", () => {
  const { terraform, variable, ...rest } = backblaze();
  expect(Object.keys(variable)).toEqual(["tofu_state_encryption_passphrase"]);
  expect(variable["tofu_state_encryption_passphrase"]).toMatchObject({
    description: "Passphrase encrypting Backblaze state and plans.",
    sensitive: true,
  });
  expect(terraform.encryption).toMatchObject({
    state: { method: "method.aes_gcm.encrypted", enforced: true },
    plan: { method: "method.aes_gcm.encrypted", enforced: true },
  });
  // The lock file records these constraints; a different one rewrites it.
  expect(terraform.required_providers).toEqual({
    b2: { source: "backblaze/b2", version: "0.14.1" },
    onepassword: { source: "1password/onepassword", version: "~> 3.0" },
  });
  expect(terraform.required_version).toBe(">= 1.11.0");
  expect(rest).not.toHaveProperty("import");
  expect(rest).not.toHaveProperty("moved");
  expect(rest).not.toHaveProperty("removed");
});
