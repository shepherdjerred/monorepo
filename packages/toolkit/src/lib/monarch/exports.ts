import { randomUUID } from "node:crypto";
import { mkdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { zstdDecompressSync } from "node:zlib";
import {
  GetObjectCommand,
  ListObjectsV2Command,
  NoSuchKey,
  NotFound,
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
import { resolveCredentialValues } from "#lib/credentials.ts";
import {
  artifactFilename,
  artifactsForFormat,
  DEFAULT_MONARCH_EXPORT_BUCKET,
  DEFAULT_MONARCH_EXPORT_ENDPOINT,
  DEFAULT_MONARCH_EXPORT_REGION,
  type MonarchArtifactName,
  type MonarchDownloadFormat,
  sha256Hex,
  validateSnapshotId,
} from "#lib/monarch/manifest.ts";
import { createS3Client } from "#lib/s3/client.ts";

export type MonarchExportReader = {
  readonly readObject: (key: string) => Promise<Uint8Array | undefined>;
  readonly listSnapshotIds: () => Promise<string[]>;
};

export type MonarchS3ConnectionOptions = {
  readonly bucket?: string | undefined;
  readonly endpoint?: string | undefined;
  readonly region?: string | undefined;
  readonly profile?: string | undefined;
};

function isAbsentError(error: unknown): boolean {
  if (error instanceof NoSuchKey || error instanceof NotFound) {
    return true;
  }
  return (
    error instanceof Error &&
    (error.name === "NoSuchKey" || error.name === "NotFound")
  );
}

async function resolveBrokeredSeaweedCredentials(): Promise<{
  accessKeyId: string;
  secretAccessKey: string;
}> {
  const values = await resolveCredentialValues([
    "SEAWEEDFS_S3_ACCESS_KEY_ID",
    "SEAWEEDFS_S3_SECRET_ACCESS_KEY",
  ]);
  const accessKeyId = values["SEAWEEDFS_S3_ACCESS_KEY_ID"] ?? "";
  const secretAccessKey = values["SEAWEEDFS_S3_SECRET_ACCESS_KEY"] ?? "";
  if (accessKeyId.length === 0 || secretAccessKey.length === 0) {
    throw new Error(
      "Could not resolve SeaweedFS S3 credentials. Set MONARCH_EXPORT_S3_ACCESS_KEY_ID/MONARCH_EXPORT_S3_SECRET_ACCESS_KEY, pass --profile, or enroll the 1Password service account.",
    );
  }
  return { accessKeyId, secretAccessKey };
}

async function buildMonarchS3Client(
  options: MonarchS3ConnectionOptions,
  env: Readonly<Record<string, string | undefined>>,
): Promise<S3Client> {
  if (options.profile !== undefined && options.profile.length > 0) {
    return createS3Client(options.profile);
  }
  const endpoint =
    options.endpoint ??
    env["MONARCH_EXPORT_S3_ENDPOINT"] ??
    DEFAULT_MONARCH_EXPORT_ENDPOINT;
  const region =
    options.region ??
    env["MONARCH_EXPORT_S3_REGION"] ??
    DEFAULT_MONARCH_EXPORT_REGION;
  const envAccess = env["MONARCH_EXPORT_S3_ACCESS_KEY_ID"]?.trim();
  const envSecret = env["MONARCH_EXPORT_S3_SECRET_ACCESS_KEY"]?.trim();
  const hasStaticEnv =
    envAccess !== undefined &&
    envSecret !== undefined &&
    envAccess.length > 0 &&
    envSecret.length > 0;
  const credentials = hasStaticEnv
    ? { accessKeyId: envAccess, secretAccessKey: envSecret }
    : await resolveBrokeredSeaweedCredentials();
  return new S3Client({
    credentials,
    endpoint,
    forcePathStyle: true,
    region,
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
}

async function listSnapshotIdsFromS3(
  client: S3Client,
  bucket: string,
): Promise<string[]> {
  const ids = new Set<string>();
  let continuationToken: string | undefined;
  do {
    const page = await client.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: "snapshots/",
        Delimiter: "/",
        ...(continuationToken === undefined
          ? {}
          : { ContinuationToken: continuationToken }),
      }),
    );
    for (const entry of page.CommonPrefixes ?? []) {
      const prefix = entry.Prefix;
      if (prefix === undefined || !prefix.startsWith("snapshots/")) continue;
      const id = prefix.slice("snapshots/".length).replace(/\/$/u, "");
      if (id.length > 0) ids.add(id);
    }
    continuationToken =
      page.IsTruncated === true ? page.NextContinuationToken : undefined;
  } while (continuationToken !== undefined);
  return [...ids].toSorted((a, b) => b.localeCompare(a));
}

export async function createS3MonarchExportReader(
  options: MonarchS3ConnectionOptions = {},
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): Promise<MonarchExportReader> {
  const bucket =
    options.bucket ??
    env["MONARCH_EXPORT_S3_BUCKET"] ??
    DEFAULT_MONARCH_EXPORT_BUCKET;
  const client = await buildMonarchS3Client(options, env);

  return {
    async readObject(key) {
      try {
        const res = await client.send(
          new GetObjectCommand({ Bucket: bucket, Key: key }),
        );
        if (res.Body === undefined) return;
        return await res.Body.transformToByteArray();
      } catch (error: unknown) {
        if (isAbsentError(error)) return;
        throw error;
      }
    },
    listSnapshotIds: () => listSnapshotIdsFromS3(client, bucket),
  };
}

export async function readLatestManifest(
  reader: MonarchExportReader,
): Promise<MonarchExportLatestManifest> {
  const raw = await reader.readObject(LATEST_MANIFEST_KEY);
  if (raw === undefined) {
    throw new Error(
      `No '${LATEST_MANIFEST_KEY}' found in Monarch export bucket (has the first daily export run yet?).`,
    );
  }
  const text = new TextDecoder("utf-8").decode(raw);
  return MonarchExportLatestManifestSchema.parse(JSON.parse(text));
}

export async function readSnapshotManifest(
  reader: MonarchExportReader,
  snapshotId: string,
): Promise<MonarchExportSnapshotManifest> {
  const validId = validateSnapshotId(snapshotId);
  const key = `snapshots/${validId}/manifest.json`;
  const raw = await reader.readObject(key);
  if (raw === undefined) {
    throw new Error(`Snapshot '${validId}' not found (missing '${key}').`);
  }
  const text = new TextDecoder("utf-8").decode(raw);
  return MonarchExportSnapshotManifestSchema.parse(JSON.parse(text));
}

export async function readVerifiedArtifact(
  reader: MonarchExportReader,
  artifact: MonarchExportArtifact,
): Promise<Uint8Array> {
  const bytes = await reader.readObject(artifact.key);
  if (bytes === undefined) {
    throw new Error(`Missing snapshot object '${artifact.key}' in S3.`);
  }
  const actualSha = sha256Hex(bytes);
  if (actualSha !== artifact.sha256) {
    throw new Error(
      `SHA-256 mismatch for '${artifact.key}': expected ${artifact.sha256}, got ${actualSha}.`,
    );
  }
  return bytes;
}

async function writeAtomic(
  targetPath: string,
  bytes: Uint8Array,
): Promise<void> {
  const tempPath = `${targetPath}.tmp-${randomUUID()}`;
  try {
    await Bun.write(tempPath, bytes);
    await rename(tempPath, targetPath);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => {
      /* keep original error */
    });
    throw error;
  }
}

export type DownloadedArtifactFile = {
  readonly artifact: MonarchArtifactName;
  readonly key: string;
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly skipped: boolean;
  readonly decompressed: boolean;
};

export type DownloadSnapshotResult = {
  readonly snapshotId: string;
  readonly exportedAt: string;
  readonly contentDigest: string;
  readonly accountCount: number;
  readonly transactionCount: number;
  readonly balanceRowCount: number;
  readonly outputDir: string;
  readonly manifestPath: string;
  readonly files: readonly DownloadedArtifactFile[];
};

async function tryReuseCachedArtifact(
  targetPath: string,
  name: MonarchArtifactName,
  artifact: MonarchExportArtifact,
): Promise<DownloadedArtifactFile | undefined> {
  const existing = Bun.file(targetPath);
  if (!(await existing.exists())) return;
  const existingBytes = new Uint8Array(await existing.arrayBuffer());
  if (sha256Hex(existingBytes) !== artifact.sha256) return;
  return {
    artifact: name,
    key: artifact.key,
    path: targetPath,
    bytes: existingBytes.byteLength,
    sha256: artifact.sha256,
    skipped: true,
    decompressed: false,
  };
}

async function downloadOneArtifact(input: {
  readonly reader: MonarchExportReader;
  readonly resolvedDir: string;
  readonly name: MonarchArtifactName;
  readonly artifact: MonarchExportArtifact;
  readonly decompress: boolean;
  readonly force: boolean;
  readonly onProgress?: ((line: string) => void) | undefined;
}): Promise<DownloadedArtifactFile> {
  const baseFilename = artifactFilename(input.name);
  const shouldDecompress =
    input.decompress && baseFilename.endsWith(".json.zst");
  const targetFilename = shouldDecompress
    ? baseFilename.slice(0, -".zst".length)
    : baseFilename;
  const targetPath = path.join(input.resolvedDir, targetFilename);

  if (!shouldDecompress && !input.force) {
    const cached = await tryReuseCachedArtifact(
      targetPath,
      input.name,
      input.artifact,
    );
    if (cached !== undefined) {
      input.onProgress?.(`up to date ${targetFilename}`);
      return cached;
    }
  }

  input.onProgress?.(`downloading ${input.artifact.key}`);
  const rawBytes = await readVerifiedArtifact(input.reader, input.artifact);
  const outputBytes = shouldDecompress
    ? new Uint8Array(zstdDecompressSync(rawBytes))
    : rawBytes;
  await writeAtomic(targetPath, outputBytes);
  return {
    artifact: input.name,
    key: input.artifact.key,
    path: targetPath,
    bytes: outputBytes.byteLength,
    sha256: shouldDecompress ? sha256Hex(outputBytes) : input.artifact.sha256,
    skipped: false,
    decompressed: shouldDecompress,
  };
}

export async function downloadSnapshot(input: {
  readonly reader: MonarchExportReader;
  readonly manifest: MonarchExportSnapshotManifest;
  readonly outputDir: string;
  readonly format: MonarchDownloadFormat;
  readonly decompress: boolean;
  readonly force: boolean;
  readonly onProgress?: ((line: string) => void) | undefined;
}): Promise<DownloadSnapshotResult> {
  const resolvedDir = path.resolve(input.outputDir);
  await mkdir(resolvedDir, { recursive: true });

  const downloaded: DownloadedArtifactFile[] = [];
  for (const name of artifactsForFormat(input.format)) {
    downloaded.push(
      await downloadOneArtifact({
        reader: input.reader,
        resolvedDir,
        name,
        artifact: input.manifest.artifacts[name],
        decompress: input.decompress,
        force: input.force,
        onProgress: input.onProgress,
      }),
    );
  }

  const manifestPath = path.join(resolvedDir, "manifest.json");
  const manifestBytes = new TextEncoder().encode(
    `${JSON.stringify(input.manifest, null, 2)}\n`,
  );
  await writeAtomic(manifestPath, manifestBytes);

  return {
    snapshotId: input.manifest.snapshotId,
    exportedAt: input.manifest.exportedAt,
    contentDigest: input.manifest.contentDigest,
    accountCount: input.manifest.accountCount,
    transactionCount: input.manifest.transactionCount,
    balanceRowCount: input.manifest.balanceRowCount,
    outputDir: resolvedDir,
    manifestPath,
    files: downloaded,
  };
}
