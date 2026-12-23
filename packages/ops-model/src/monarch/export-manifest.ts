import { z } from "zod/v4";

export const LATEST_MANIFEST_KEY = "latest.json";

const SHA256_HEX_SCHEMA = z.string().regex(/^[a-f0-9]{64}$/u);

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
  exportedAt: z.iso.datetime({ offset: true }),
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
    lastVerifiedAt: z.iso.datetime({ offset: true }),
  });

export type MonarchExportLatestManifest = z.infer<
  typeof MonarchExportLatestManifestSchema
>;
