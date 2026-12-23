import { createHash } from "node:crypto";
import { z } from "zod";
import { redactSecrets } from "#lib/s3/share.ts";

export const DEFAULT_MONARCH_EXPORT_BUCKET = "monarch-exports";
export const DEFAULT_MONARCH_EXPORT_ENDPOINT =
  "https://seaweedfs-s3.tailnet-1a49.ts.net";
export const DEFAULT_MONARCH_EXPORT_REGION = "us-east-1";
export const LATEST_MANIFEST_KEY = "latest.json";

const SHA256_HEX_SCHEMA = z.string().regex(/^[a-f0-9]{64}$/u);
const SNAPSHOT_ID_RE = /^[A-Za-z0-9][\w.-]{0,127}$/u;

export const MonarchExportArtifactSchema = z.object({
  key: z.string().min(1),
  sha256: SHA256_HEX_SCHEMA,
  bytes: z.number().int().nonnegative(),
  contentType: z.string().min(1),
});

export type MonarchExportArtifact = z.infer<typeof MonarchExportArtifactSchema>;

const MonarchExportManifestBaseSchema = z.object({
  schemaVersion: z.literal(1),
  snapshotId: z.string().min(1),
  exportedAt: z.string().min(1),
  contentDigest: SHA256_HEX_SCHEMA,
  accountCount: z.number().int().nonnegative(),
  transactionCount: z.number().int().nonnegative(),
  balanceRowCount: z.number().int().nonnegative(),
  sessionExpiresAt: z.number().int().nullable(),
  artifacts: z.object({
    transactionsCsv: MonarchExportArtifactSchema,
    accountBalancesCsv: MonarchExportArtifactSchema,
    transactionsJsonZst: MonarchExportArtifactSchema,
    accountBalancesJsonZst: MonarchExportArtifactSchema,
    accountsJsonZst: MonarchExportArtifactSchema,
  }),
});

export const MonarchExportSnapshotManifestSchema =
  MonarchExportManifestBaseSchema;

export type MonarchExportSnapshotManifest = z.infer<
  typeof MonarchExportSnapshotManifestSchema
>;

export const MonarchExportLatestManifestSchema =
  MonarchExportManifestBaseSchema.extend({
    manifestKey: z.string().min(1),
    lastVerifiedAt: z.string().min(1),
  });

export type MonarchExportLatestManifest = z.infer<
  typeof MonarchExportLatestManifestSchema
>;

export type MonarchArtifactName =
  keyof MonarchExportSnapshotManifest["artifacts"];

export type MonarchDownloadFormat = "csv" | "json" | "all";

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function validateSnapshotId(snapshotId: string): string {
  if (!SNAPSHOT_ID_RE.test(snapshotId) || snapshotId.includes("..")) {
    throw new Error(
      `Invalid snapshot id '${snapshotId}': expected a date/timestamp identifier like '2026-12-22'.`,
    );
  }
  return snapshotId;
}

export function artifactFilename(name: MonarchArtifactName): string {
  switch (name) {
    case "transactionsCsv":
      return "transactions.csv";
    case "accountBalancesCsv":
      return "account-balances.csv";
    case "transactionsJsonZst":
      return "transactions.json.zst";
    case "accountBalancesJsonZst":
      return "account-balances.json.zst";
    case "accountsJsonZst":
      return "accounts.json.zst";
  }
}

export function artifactsForFormat(
  format: MonarchDownloadFormat,
): readonly MonarchArtifactName[] {
  switch (format) {
    case "csv":
      return ["transactionsCsv", "accountBalancesCsv"];
    case "json":
      return [
        "transactionsJsonZst",
        "accountBalancesJsonZst",
        "accountsJsonZst",
      ];
    case "all":
      return [
        "transactionsCsv",
        "accountBalancesCsv",
        "transactionsJsonZst",
        "accountBalancesJsonZst",
        "accountsJsonZst",
      ];
  }
}

export function describeMonarchS3Error(error: unknown, bucket: string): string {
  const name = error instanceof Error ? error.name : "Error";
  const message = error instanceof Error ? error.message : String(error);
  const metadata: unknown =
    error instanceof Error ? Reflect.get(error, "$metadata") : undefined;
  const status: unknown =
    typeof metadata === "object" && metadata !== null
      ? Reflect.get(metadata, "httpStatusCode")
      : undefined;
  if (name === "NoSuchBucket") {
    return `bucket '${bucket}' does not exist yet on SeaweedFS.`;
  }
  if (name === "AccessDenied" || status === 403) {
    return `access denied reading bucket '${bucket}'. Check MONARCH_EXPORT_S3_* credentials, AWS profile, or SeaweedFS permissions.`;
  }
  return redactSecrets(`${name}: ${message}`);
}
