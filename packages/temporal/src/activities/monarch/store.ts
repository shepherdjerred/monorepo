import { createHash } from "node:crypto";
import { zstdCompressSync } from "node:zlib";
import {
  GetObjectCommand,
  NoSuchKey,
  NotFound,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import {
  LATEST_MANIFEST_KEY,
  type MonarchExportArtifact,
  type MonarchExportLatestManifest,
  MonarchExportLatestManifestSchema,
  type MonarchExportSnapshotManifest,
  MonarchExportSnapshotManifestSchema,
} from "@shepherdjerred/ops-model/monarch/export-manifest.ts";
import type { MonarchExportPayload } from "./client.ts";

export type MonarchExportObjectStore = {
  readonly readLatest: () => Promise<MonarchExportLatestManifest | undefined>;
  readonly writeLatest: (
    manifest: MonarchExportLatestManifest,
  ) => Promise<void>;
  readonly putBytes: (
    key: string,
    body: Uint8Array,
    contentType: string,
  ) => Promise<void>;
};

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function computeContentDigest(input: {
  readonly transactionsCsvSha256: string;
  readonly accountBalancesCsvSha256: string;
  readonly accountsJsonSha256: string;
}): string {
  const canonical = [
    `transactions_csv:${input.transactionsCsvSha256}`,
    `account_balances_csv:${input.accountBalancesCsvSha256}`,
    `accounts_json:${input.accountsJsonSha256}`,
  ].join("\n");
  return sha256Hex(Buffer.from(canonical, "utf8"));
}

export function chooseSnapshotId(
  exportedAtIso: string,
  previousSnapshotId?: string,
): string {
  const datePart = exportedAtIso.slice(0, 10);
  if (previousSnapshotId !== datePart) {
    return datePart;
  }
  const compactTimestamp = exportedAtIso
    .replaceAll("-", "")
    .replaceAll(":", "")
    .replace(/\.\d+Z$/u, "Z");
  return `${datePart}-${compactTimestamp.slice(9)}`;
}

export function snapshotKeysFor(snapshotId: string) {
  const prefix = `snapshots/${snapshotId}/`;
  return {
    prefix,
    manifestKey: `${prefix}manifest.json`,
    transactionsCsvKey: `${prefix}transactions.csv`,
    accountBalancesCsvKey: `${prefix}account-balances.csv`,
    transactionsJsonZstKey: `${prefix}transactions.json.zst`,
    accountBalancesJsonZstKey: `${prefix}account-balances.json.zst`,
    accountsJsonZstKey: `${prefix}accounts.json.zst`,
  };
}

export type PersistMonarchExportResult = {
  readonly status: "snapshotted" | "unchanged";
  readonly snapshotId: string;
  readonly contentDigest: string;
  readonly totalUploadedBytes: number;
  readonly manifest: MonarchExportLatestManifest;
};

export async function persistMonarchExport(input: {
  readonly store: MonarchExportObjectStore;
  readonly payload: MonarchExportPayload;
  readonly exportedAt: string;
  readonly onHeartbeat?: ((stage: string) => void) | undefined;
}): Promise<PersistMonarchExportResult> {
  const transactionsCsvBytes = Buffer.from(
    input.payload.transactionsCsv,
    "utf8",
  );
  const accountBalancesCsvBytes = Buffer.from(
    input.payload.accountBalancesCsv,
    "utf8",
  );
  const accountsJsonBytes = Buffer.from(
    JSON.stringify(input.payload.accounts, null, 2),
    "utf8",
  );
  const transactionsCsvSha256 = sha256Hex(transactionsCsvBytes);
  const accountBalancesCsvSha256 = sha256Hex(accountBalancesCsvBytes);
  const accountsJsonSha256 = sha256Hex(accountsJsonBytes);
  const contentDigest = computeContentDigest({
    transactionsCsvSha256,
    accountBalancesCsvSha256,
    accountsJsonSha256,
  });

  input.onHeartbeat?.("s3-read-latest");
  const previous = await input.store.readLatest();
  if (previous?.contentDigest === contentDigest) {
    const refreshedLatest: MonarchExportLatestManifest = {
      ...previous,
      lastVerifiedAt: input.exportedAt,
      sessionExpiresAt: input.payload.sessionExpiresAt,
    };
    input.onHeartbeat?.("s3-write-latest-unchanged");
    await input.store.writeLatest(refreshedLatest);
    return {
      status: "unchanged",
      snapshotId: previous.snapshotId,
      contentDigest,
      totalUploadedBytes: 0,
      manifest: refreshedLatest,
    };
  }

  const snapshotId = chooseSnapshotId(input.exportedAt, previous?.snapshotId);
  const keys = snapshotKeysFor(snapshotId);

  const transactionsJsonZstBytes = zstdCompressSync(
    Buffer.from(JSON.stringify(input.payload.transactionsRows), "utf8"),
  );
  const accountBalancesJsonZstBytes = zstdCompressSync(
    Buffer.from(JSON.stringify(input.payload.accountBalancesRows), "utf8"),
  );
  const accountsJsonZstBytes = zstdCompressSync(accountsJsonBytes);

  const uploads = [
    [keys.transactionsCsvKey, transactionsCsvBytes, "text/csv; charset=utf-8"],
    [
      keys.accountBalancesCsvKey,
      accountBalancesCsvBytes,
      "text/csv; charset=utf-8",
    ],
    [keys.transactionsJsonZstKey, transactionsJsonZstBytes, "application/zstd"],
    [
      keys.accountBalancesJsonZstKey,
      accountBalancesJsonZstBytes,
      "application/zstd",
    ],
    [keys.accountsJsonZstKey, accountsJsonZstBytes, "application/zstd"],
  ] as const;

  let totalUploadedBytes = 0;
  for (const [key, bytes, contentType] of uploads) {
    input.onHeartbeat?.(`s3-put:${key}`);
    await input.store.putBytes(key, bytes, contentType);
    totalUploadedBytes += bytes.byteLength;
  }

  const artifactEntry = (
    key: string,
    bytes: Uint8Array,
    contentType: string,
    sha256 = sha256Hex(bytes),
  ): MonarchExportArtifact => ({
    key,
    sha256,
    bytes: bytes.byteLength,
    contentType,
  });

  const artifacts: MonarchExportSnapshotManifest["artifacts"] = {
    transactionsCsv: artifactEntry(
      keys.transactionsCsvKey,
      transactionsCsvBytes,
      "text/csv; charset=utf-8",
      transactionsCsvSha256,
    ),
    accountBalancesCsv: artifactEntry(
      keys.accountBalancesCsvKey,
      accountBalancesCsvBytes,
      "text/csv; charset=utf-8",
      accountBalancesCsvSha256,
    ),
    transactionsJsonZst: artifactEntry(
      keys.transactionsJsonZstKey,
      transactionsJsonZstBytes,
      "application/zstd",
    ),
    accountBalancesJsonZst: artifactEntry(
      keys.accountBalancesJsonZstKey,
      accountBalancesJsonZstBytes,
      "application/zstd",
    ),
    accountsJsonZst: artifactEntry(
      keys.accountsJsonZstKey,
      accountsJsonZstBytes,
      "application/zstd",
    ),
  };

  const snapshotManifest: MonarchExportSnapshotManifest =
    MonarchExportSnapshotManifestSchema.parse({
      schemaVersion: 1,
      snapshotId,
      exportedAt: input.exportedAt,
      contentDigest,
      accountCount: input.payload.accounts.length,
      transactionCount: input.payload.transactionsRows.length,
      balanceRowCount: input.payload.accountBalancesRows.length,
      sessionExpiresAt: input.payload.sessionExpiresAt,
      artifacts,
    });
  const snapshotManifestBytes = Buffer.from(
    `${JSON.stringify(snapshotManifest, null, 2)}\n`,
    "utf8",
  );

  input.onHeartbeat?.(`s3-put:${keys.manifestKey}`);
  await input.store.putBytes(
    keys.manifestKey,
    snapshotManifestBytes,
    "application/json; charset=utf-8",
  );
  totalUploadedBytes += snapshotManifestBytes.byteLength;

  const latestManifest: MonarchExportLatestManifest =
    MonarchExportLatestManifestSchema.parse({
      schemaVersion: 1,
      snapshotId,
      manifestKey: keys.manifestKey,
      exportedAt: input.exportedAt,
      lastVerifiedAt: input.exportedAt,
      contentDigest,
      accountCount: input.payload.accounts.length,
      transactionCount: input.payload.transactionsRows.length,
      balanceRowCount: input.payload.accountBalancesRows.length,
      sessionExpiresAt: input.payload.sessionExpiresAt,
      artifacts,
    });

  // Advance latest.json strictly AFTER every snapshot object and manifest.json succeeded.
  input.onHeartbeat?.("s3-write-latest");
  await input.store.writeLatest(latestManifest);

  return {
    status: "snapshotted",
    snapshotId,
    contentDigest,
    totalUploadedBytes,
    manifest: latestManifest,
  };
}

function readMonarchS3Config(
  env: Readonly<Record<string, string | undefined>>,
) {
  const get = (key: string): string => {
    const raw = env[key]?.trim();
    if (raw === undefined || raw === "") {
      throw new Error(
        `Missing required env var ${key} for Monarch export S3 store`,
      );
    }
    return raw;
  };
  return {
    bucket: get("MONARCH_EXPORT_S3_BUCKET"),
    endpoint: get("S3_ENDPOINT"),
    region: env["S3_REGION"] ?? env["AWS_REGION"] ?? "us-east-1",
    accessKeyId: get("AWS_ACCESS_KEY_ID"),
    secretAccessKey: get("AWS_SECRET_ACCESS_KEY"),
  };
}

function isObjectAbsentError(error: unknown): boolean {
  if (error instanceof NoSuchKey || error instanceof NotFound) {
    return true;
  }
  return (
    error instanceof Error &&
    (error.name === "NoSuchKey" || error.name === "NotFound")
  );
}

export function createS3MonarchExportStore(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): MonarchExportObjectStore {
  const cfg = readMonarchS3Config(env);
  const client = new S3Client({
    credentials: {
      accessKeyId: cfg.accessKeyId,
      secretAccessKey: cfg.secretAccessKey,
    },
    endpoint: cfg.endpoint,
    forcePathStyle: true,
    region: cfg.region,
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });

  return {
    async readLatest() {
      try {
        const res = await client.send(
          new GetObjectCommand({
            Bucket: cfg.bucket,
            Key: LATEST_MANIFEST_KEY,
          }),
        );
        const raw = await res.Body?.transformToString("utf8");
        return raw === undefined
          ? undefined
          : MonarchExportLatestManifestSchema.parse(JSON.parse(raw));
      } catch (error: unknown) {
        if (isObjectAbsentError(error)) {
          return;
        }
        throw error;
      }
    },

    async writeLatest(manifest) {
      const validated = MonarchExportLatestManifestSchema.parse(manifest);
      const body = `${JSON.stringify(validated, null, 2)}\n`;
      await client.send(
        new PutObjectCommand({
          Body: body,
          Bucket: cfg.bucket,
          ContentType: "application/json; charset=utf-8",
          Key: LATEST_MANIFEST_KEY,
        }),
      );
    },

    async putBytes(key, body, contentType) {
      await client.send(
        new PutObjectCommand({
          Body: body,
          Bucket: cfg.bucket,
          ContentLength: body.byteLength,
          ContentType: contentType,
          Key: key,
        }),
      );
    },
  };
}
